//! What an agent's browser tools show of a page's secret fields, and of a tab the user has taken
//! (PLX-1962), in a real browser.

use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use parallax_protocol::{
    PreviewCallParams, PreviewCallResult, PreviewInput, PreviewInputParams, RunId,
};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use super::{HUMAN, Tab, lock};
use crate::server::Daemon;

/// A browser that is already on this machine: the shell plxd installed, or Linux's Chrome, which
/// GitHub's x64 runners have. Not macOS's Chrome, which may ask for the keychain.
fn chrome() -> Option<PathBuf> {
    let tools = std::env::home_dir()?.join(".parallax/tools");
    crate::browser::installed_in(&tools)
        .into_iter()
        .chain([PathBuf::from("/usr/bin/google-chrome")])
        .find(|path| path.is_file())
}

/// One thread's browser tab on a page of the test's own.
struct Fixture {
    daemon: Arc<Daemon>,
    run: RunId,
    _dir: tempfile::TempDir,
}

impl Fixture {
    /// Opens `html`. `None` where there is no browser to test with, which CI's x64 Linux always has.
    async fn open(html: &str) -> Option<Self> {
        let Some(chrome) = chrome() else {
            assert!(
                !(cfg!(all(target_os = "linux", target_arch = "x86_64"))
                    && std::env::var_os("CI").is_some()),
                "CI's x64 Linux has no Chrome to test the agent's browser with"
            );
            eprintln!("skipped: no Chrome on this machine");
            return None;
        };
        let dir = tempfile::tempdir().unwrap();
        let daemon = Daemon::for_tests(dir.path(), 100, Duration::from_secs(90));
        let installed =
            crate::browser::installed_in(&daemon.previews.launcher.data_dir().tools_dir()).unwrap();
        std::fs::create_dir_all(installed.parent().unwrap()).unwrap();
        // Chrome proper needs the flag, and the shell ignores it.
        let script = format!("#!/bin/sh\nexec '{}' --headless \"$@\"\n", chrome.display());
        std::fs::write(&installed, script).unwrap();
        std::fs::set_permissions(&installed, std::fs::Permissions::from_mode(0o755)).unwrap();

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let page = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{html}",
            html.len()
        );
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let page = page.clone();
                tokio::spawn(async move {
                    let _ = stream.read(&mut [0; 4096]).await;
                    let _ = stream.write_all(page.as_bytes()).await;
                });
            }
        });
        let fixture = Self {
            daemon,
            run: RunId::generate(),
            _dir: dir,
        };
        fixture
            .ok(
                "preview_open",
                json!({"url": format!("http://127.0.0.1:{port}/")}),
            )
            .await;
        Some(fixture)
    }

    async fn call(&self, tool: &str, arguments: Value) -> PreviewCallResult {
        let params = PreviewCallParams {
            run_id: self.run,
            tool: tool.to_owned(),
            arguments,
        };
        self.daemon.previews.call(&self.daemon, params).await
    }

    async fn ok(&self, tool: &str, arguments: Value) -> PreviewCallResult {
        let result = self.call(tool, arguments).await;
        assert!(!result.error, "{tool}: {}", result.text);
        result
    }

    async fn snapshot(&self) -> String {
        self.ok("preview_snapshot", json!({})).await.text
    }

    async fn image(&self) -> String {
        let result = self
            .ok("preview_snapshot", json!({"includeImage": true}))
            .await;
        result.image.unwrap()
    }

    async fn evaluate(&self, expression: &str) {
        self.ok("preview_evaluate", json!({"expression": expression}))
            .await;
    }

    async fn tab(&self) -> Arc<Tab> {
        self.daemon.previews.tab(self.run, None).await.unwrap()
    }

    /// The user's input, as the app sends it.
    async fn user(&self, input: PreviewInput) {
        let params = PreviewInputParams {
            run_id: self.run,
            tab_id: self.tab().await.id.clone(),
            input,
        };
        self.daemon.previews.input(params).await.unwrap();
    }

    async fn user_types(&self, text: &str) {
        for c in text.chars() {
            for down in [true, false] {
                self.user(PreviewInput::Key {
                    down,
                    key: c.to_string(),
                    code: None,
                    text: down.then(|| c.to_string()),
                    modifiers: 0,
                })
                .await;
            }
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn snapshots_leave_secret_values_out() {
    let html = r#"<!doctype html><body>
        <input aria-label="Name" value="shown-name">
        <input aria-label="Plain" type="password" value="secret-1">
        <input aria-label="Shown" id="shown" type="PASSWORD" value="secret-2">
        <input aria-label="Current" autocomplete="current-password" value="secret-3">
        <input aria-label="New" autocomplete="section-a New-Password webauthn" value="secret-4">
        <textarea autocomplete="one-time-code">secret-5</textarea>
        <input aria-label="Card" type="tel" autocomplete="billing cc-number" value="secret-6">
        <select aria-label="Month" autocomplete="cc-exp-month"><option value="secret-7">May</option></select>
        <form><input aria-label="Digit 1" maxlength="1" autocomplete="one-time-code" value="7">
          <input aria-label="Digit 2" maxlength="1" value="8"></form>
        <input aria-label="Empty" type="password">
        <div id="swapped"><input aria-label="Swapped" name="pin" type="password"></div>
        <div id="filled"><input name="filled" type="password" value="secret-11"></div>
        <div tabindex="0" id="around"><textarea autocomplete="cc-name">secret-12</textarea></div>
        <input aria-label="Dotted" style="-webkit-text-security: disc" value="secret-13">
        <h2 id="pin">Heading</h2>
        <button id="pin">Button</button>
        <div id="host"></div>
        <iframe srcdoc="<input type=password value=secret-8>"></iframe>
        <script>
          host.attachShadow({ mode: "open" }).innerHTML = "<input type=password value=secret-9>";
        </script>"#;
    let Some(fixture) = Fixture::open(html).await else {
        return;
    };
    fixture.evaluate("shown.type = 'text'").await;
    fixture
        .ok(
            "preview_type",
            json!({"selector": "[name=pin]", "text": "secret-10"}),
        )
        .await;
    fixture
        .evaluate("(() => { const { value } = document.querySelector('[name=pin]'); swapped.innerHTML = '<input aria-label=\"Swapped\" name=\"pin\">'; swapped.firstChild.value = value; })()")
        .await;

    // A field the page filled in itself, and swaps without anyone typing in it.
    fixture
        .evaluate("filled.innerHTML = '<input aria-label=\"Filled\" name=\"filled\" value=\"secret-11\">'")
        .await;

    let text = fixture.snapshot().await;
    assert!(!text.contains("secret-"), "{text}");
    let outline = serde_json::from_str::<Value>(&text).unwrap();
    let outline = outline["accessibilityTree"].as_str().unwrap();
    let line = |name: &str| {
        let quoted = format!("\"{name}\"");
        outline
            .lines()
            .find(|line| line.contains(&quoted))
            .unwrap_or_else(|| panic!("no {name} in {outline}"))
    };
    assert!(line("Name").ends_with("value=\"shown-name\""), "{outline}");
    for name in [
        "Plain", "Shown", "Current", "New", "", "Card", "Month", "Digit 1", "Digit 2", "Swapped",
        "Filled", "Dotted",
    ] {
        assert!(line(name).ends_with(" [filled]"), "{name}: {outline}");
    }
    // They have a password field's name as their id, and still have their own names.
    assert!(!line("Heading").contains("[filled]") && !line("Button").contains("[filled]"));
    assert!(!line("Empty").contains("[filled]"), "{outline}");
}

#[tokio::test(flavor = "multi_thread")]
async fn images_leave_secret_values_out() {
    let html = r#"<!doctype html><body>
        <input id="name" value="aaaa">
        <input id="shown" type="password" value="aaaa" style="transition-duration: 5s">
        <input id="card" type="tel" autocomplete="cc-number" value="1111">
        <select id="month" autocomplete="cc-exp-month"><option>11</option><option>12</option></select>
        <select id="rows" size="3" autocomplete="cc-type" style="text-shadow: 0 0 red"><option>aa</option><option>bb</option></select>
        <div id="filled"></div>
        <div id="hidden"></div>
        <div id="declared"><template shadowrootmode="open"><input type="password" value="aaaa"></template></div>
        <div id="host"></div>
        <iframe id="frame" srcdoc="<input autocomplete=one-time-code value=1111>"></iframe>
        <script>
          host.attachShadow({ mode: "open" }).innerHTML = "<input autocomplete=cc-csc value=1111>";
          shown.type = "text";
          rows.value = "aa";
          const fill = (host, mode) => {
            const root = host.attachShadow({ mode });
            root.innerHTML = "<input type=password value=aaaa>";
            return root.firstChild;
          };
          const inputs = [fill(filled, "open"), fill(hidden, "closed")];
          addEventListener("load", () => {
            inputs.push(declared.shadowRoot.firstChild);
            for (const input of inputs) input.type = "text";
          });
        </script>"#;
    let Some(fixture) = Fixture::open(html).await else {
        return;
    };
    let before = fixture.image().await;
    // Each of the same length as before, so the pictures match where they show only dots.
    for change in [
        "shown.value = 'bbbb'",
        "card.value = '2222'",
        "month.value = '12'",
        "rows.value = 'bb'",
        "inputs[0].value = 'bbbb'",
        "inputs[1].value = 'bbbb'",
        "inputs[2].value = 'bbbb'",
        "host.shadowRoot.querySelector('input').value = '2222'",
        "frame.contentDocument.querySelector('input').value = '2222'",
    ] {
        fixture.evaluate(change).await;
        assert!(fixture.image().await == before, "{change} shows");
    }
    // The page is as it was afterwards.
    let style = json!({"expression": "[getComputedStyle(shown).webkitTextSecurity, shown.style.cssText, card.hasAttribute('style')].join()"});
    let style = fixture.ok("preview_evaluate", style).await.text;
    assert!(
        style.contains("\"none,transition-duration: 5s;,false\""),
        "{style}"
    );
    fixture
        .evaluate("document.getElementById('name').value = 'bbbb'")
        .await;
    assert!(fixture.image().await != before, "an ordinary field shows");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_agent_sees_nothing_while_the_user_has_the_tab() {
    let html = r#"<!doctype html><body><input aria-label="Password" id="field" type="password" autofocus>
        <button onclick="field.type = 'text'">Show</button>"#;
    let Some(fixture) = Fixture::open(html).await else {
        return;
    };
    fixture
        .ok("preview_click", json!({"selector": "#field"}))
        .await;
    fixture.ok("preview_recording_start", json!({})).await;
    let tab = fixture.tab().await;
    let encoder = lock(&tab.live)
        .recording
        .as_ref()
        .map(|recording| recording.encoder.session.clone())
        .unwrap();
    let recorder = async |expression: &str| {
        let params = json!({"expression": expression, "returnByValue": true});
        let call = tab
            .page
            .browser
            .call("Runtime.evaluate", params, Some(&encoder));
        call.await.unwrap()["result"]["value"].clone()
    };
    recorder("(() => { const { frame } = __plxRecorder; window.frames_ = 0; __plxRecorder.frame = (data) => { frames_++; frame(data); }; })()").await;

    // Two calls wait their turn behind this one when the user takes the tab.
    let waiting = json!({"text": "never", "timeoutMs": 1500});
    let later = async |tool, arguments| {
        tokio::time::sleep(Duration::from_millis(300)).await;
        fixture.call(tool, arguments).await
    };
    let (_, snapshot, evaluated, ()) = tokio::join!(
        fixture.call("preview_wait_for", waiting),
        later("preview_snapshot", json!({"save": true})),
        later("preview_evaluate", json!({"expression": "1"})),
        async {
            tokio::time::sleep(Duration::from_millis(700)).await;
            fixture.user(PreviewInput::Control { take: true }).await;
        }
    );
    for result in [snapshot, evaluated] {
        assert!(result.error && result.text == HUMAN, "{}", result.text);
    }
    // Frames from before the user took it have arrived by now.
    tokio::time::sleep(Duration::from_millis(300)).await;
    let frames = recorder("frames_").await;
    fixture.user_types("secret-1").await;
    let refused = fixture.call("preview_snapshot", json!({})).await;
    assert!(refused.error && refused.text == HUMAN, "{}", refused.text);
    let status = fixture.ok("preview_status", json!({})).await.text;
    assert!(status.contains("\"owner\": \"human\""), "{status}");
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(recorder("frames_").await, frames, "the recording went on");

    fixture.user(PreviewInput::Control { take: false }).await;
    fixture
        .ok("preview_click", json!({"locator": "text=Show"}))
        .await;
    let text = fixture.snapshot().await;
    assert!(
        text.contains("[filled]") && !text.contains("secret-1"),
        "{text}"
    );
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_ne!(recorder("frames_").await, frames, "the recording stopped");
}
