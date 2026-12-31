import { DurableObject } from "cloudflare:workers";

import { Limiter } from "./crypto";
import type { Env } from "./index";
import { logEvent } from "./log";
import { MAX_DAILY_TURN } from "./turn";
import { FCM, type Notification, sendApns, sendFcm } from "./push";

/** Per-user limits, each per minute. */
export const USER_LIMITS = { requests: 120, pushes: 120 };

/** How many hosts one user may register, so one account's cost has a ceiling (0068). */
export const MAX_HOSTS = 10;
/** How many removed hosts one user's list keeps, newest last, so its size has a ceiling. */
const MAX_REMOVED = 100;
const MAX_DEVICES = 20;
/** How long a deleted account's tombstone stays: past the day its last access token works, with
 *  an hour to spare (PLX-1612). The relay sets no limit on a token's `exp`, so raising an access
 *  token's lifetime in Clerk past a day needs a longer one here first. */
export const TOMBSTONE_LIFETIME = 25 * 60 * 60 * 1000;
/** An APNs device token: 32 or more bytes in hex. */
const DEVICE_TOKEN = /^[0-9a-f]{64,200}$/;
/** An FCM registration token. Google doesn't promise its form, so only what one has held:
 *  letters, digits, and `:-_`, about 160 characters. */
const FCM_TOKEN = /^[A-Za-z0-9:_-]{100,400}$/;

/** One Clerk user on the relay: the hosts they registered, their devices, and their limits. */
export class UserAccount extends DurableObject<Env> {
  private limits = new Limiter();
  /** The notifications the APNs and FCM stubs would have sent, newest last. Read by tests. */
  outbox: { device: string; notification: Notification }[] = [];

  /** Whether one more signed-in request fits in this minute. With `known`, also whether Clerk deleted
   *  this user, whose last access token works for up to a day after that (PLX-1612). An argument, not
   *  a method of its own, so a newer Worker can ask an object still on older code during a deploy. */
  allow(known = false): boolean | "deleted" {
    if (!this.limits.allow("requests", USER_LIMITS.requests)) return false;
    return known && this.deleted() ? "deleted" : true;
  }

  /** Whether the tombstone is here. */
  private deleted(): boolean {
    return this.ctx.storage.kv.get("deleted") === true;
  }

  /**
   * Clerk deleted this user, `user` by the relay's name (PLX-1612): deletes their devices, their
   * removed list, and everything the relay keeps for their hosts, whose connections close. What
   * stays is the tombstone, the one key `deleted`, for [`TOMBSTONE_LIFETIME`], so a token issued
   * before can't add anything back. Answers how many hosts it had. Throws when a host couldn't be
   * reached, which keeps the host list, so the next call finishes. Harmless to call again.
   */
  async erase(user: string): Promise<number> {
    const hosts = this.hosts();
    // Synchronous, so written at once, and nothing is added from here on.
    this.ctx.storage.kv.put("deleted", true);
    this.ctx.storage.kv.delete("removed");
    this.ctx.storage.kv.delete("devices");
    this.ctx.storage.kv.delete("turn");
    this.outbox = [];
    await this.ctx.storage.setAlarm(Date.now() + TOMBSTONE_LIFETIME);
    // Every host is tried, whichever fails. One another account has taken isn't `user`'s, and stays.
    const ended = await Promise.allSettled(
      hosts.map((id) => this.env.HOSTS.get(this.env.HOSTS.idFromName(id)).unregister(user, true)),
    );
    for (const result of ended) if (result.status === "rejected") throw result.reason;
    this.ctx.storage.kv.delete("hosts");
    return hosts.length;
  }

  /** The tombstone's end, the only alarm this object sets. One whose hosts aren't all gone, since
   *  every webhook failed, stays for a replay from Clerk's dashboard to finish. */
  async alarm() {
    const left = this.hosts().length;
    if (left) logEvent("account_deletion_unfinished", { hosts: left });
    else await this.ctx.storage.deleteAll();
  }

  /** Whether one more TURN credential fits in this UTC day, for all this user's hosts together
   *  (0118). Counted before it's asked for, so one Cloudflare refuses counts too. */
  takeTurn(): boolean {
    if (this.deleted()) return false;
    const day = new Date().toISOString().slice(0, 10);
    const saved = this.ctx.storage.kv.get<{ day: string; count: number }>("turn");
    const count = saved?.day === day ? saved.count : 0;
    if (count >= MAX_DAILY_TURN) return false;
    this.ctx.storage.kv.put("turn", { day, count: count + 1 });
    return true;
  }

  /** The hosts this user owns, by id. A host that moves to another user, or is removed, leaves
   *  the list and frees its slot. */
  hosts(): string[] {
    return this.ctx.storage.kv.get<string[]>("hosts") ?? [];
  }

  /**
   * Reserves a slot for `hostId`, unless it's this user's already or [`MAX_HOSTS`] are taken.
   * Synchronous storage, so concurrent registrations can't both take the last slot. [`release`]
   * gives a reserved slot back when the registration fails. A deleted account is full, an
   * answer every version of the Worker refuses on (PLX-1612).
   */
  reserve(hostId: string): "reserved" | "owned" | "full" {
    if (this.deleted()) return "full";
    const hosts = this.hosts();
    if (hosts.includes(hostId)) return "owned";
    if (hosts.length >= MAX_HOSTS) return "full";
    this.ctx.storage.kv.put("hosts", [...hosts, hostId]);
    return "reserved";
  }

  release(hostId: string) {
    const hosts = this.hosts();
    if (hosts.includes(hostId))
      this.ctx.storage.kv.put(
        "hosts",
        hosts.filter((id) => id !== hostId),
      );
  }

  /**
   * The hosts that left this user's account, by Remove or by moving to another user, until they
   * register under this user again. The only proof that a host left: a list without it may come
   * from a relay that lost its data, whose marks are gone too, so nothing reads as removed.
   */
  removed(): string[] {
    return this.ctx.storage.kv.get<string[]>("removed") ?? [];
  }

  /** `hostId` left this account: its slot is free, and `removed` lists it. */
  left(hostId: string) {
    if (this.deleted()) return;
    this.release(hostId);
    const removed = this.removed().filter((id) => id !== hostId);
    this.ctx.storage.kv.put("removed", [...removed, hostId].slice(-MAX_REMOVED));
  }

  /** `hostId` registered under this user, so it's on the list and no longer marked removed. Its slot
   *  may have gone with a removal since [`reserve`], so it's taken again. "full" or "deleted" when it
   *  can't be, and the caller takes the registration back. */
  joined(hostId: string): "joined" | "full" | "deleted" {
    if (this.deleted()) return "deleted";
    if (this.reserve(hostId) === "full") return "full";
    const removed = this.removed();
    if (removed.includes(hostId))
      this.ctx.storage.kv.put(
        "removed",
        removed.filter((id) => id !== hostId),
      );
    return "joined";
  }

  /** Registers an iOS device's APNs token, or an Android device's FCM token, for push. False when
   *  it isn't one, or the account is deleted. */
  async addDevice(token: string, android = false): Promise<boolean> {
    const device = android ? `${FCM}${token}` : token.toLowerCase();
    if (!(android ? FCM_TOKEN.test(token) : DEVICE_TOKEN.test(device))) return false;
    if (this.deleted()) return false;
    const devices = (await this.devices()).filter((d) => d !== device);
    devices.push(device);
    await this.ctx.storage.put("devices", devices.slice(-MAX_DEVICES));
    return true;
  }

  /** Forgets `device`, as kept: an APNs token in any case, or `fcm:` and an FCM token, whose case
   *  matters. */
  async removeDevice(device: string) {
    const devices = await this.devices();
    const kept = devices.filter((d) => d !== device && d !== device.toLowerCase());
    if (kept.length < devices.length) await this.ctx.storage.put("devices", kept);
  }

  private async devices() {
    return (await this.ctx.storage.get<string[]>("devices")) ?? [];
  }

  /** Tells this user's devices that run `run` on host `hostId` needs them, finished, or failed,
   *  with its title and text in `sealed` if plxd sent them, or with `guest`, that a guest's message
   *  waits there, and forgets any device Apple or FCM no longer knows. */
  async push(hostId: string, run: string, state: Notification["state"], sealed?: string, guest = false) {
    if (!this.limits.allow("pushes", USER_LIMITS.pushes)) return;
    const notification: Notification = { hostId, run, state, ...(guest && { guest }), ...(sealed && { sealed }) };
    for (const device of await this.devices()) {
      // The account can be deleted while an earlier device's send is under way.
      if (this.deleted()) return;
      // A send that throws, such as on a bad secret or a failed request, fails only its own device.
      // Only the error's name: JSON.parse's message can quote the secret.
      const sent = await (device.startsWith(FCM)
        ? sendFcm(this.env, device.slice(FCM.length), notification)
        : sendApns(this.env, device, notification)
      ).catch((error: unknown) => {
        console.log("push threw", device.startsWith(FCM) ? "fcm" : "apns", error instanceof Error ? error.name : typeof error);
        return "failed" as const;
      });
      if (sent === "gone") await this.removeDevice(device);
      if (sent === "stubbed") {
        this.outbox.push({ device, notification });
        this.outbox.splice(0, this.outbox.length - 50);
      }
    }
  }
}
