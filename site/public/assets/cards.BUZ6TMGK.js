/*! three.js, MIT license. Its notice is at /licenses.txt */
import{h as H,i as W}from"./chunk.B4D6GU3F.js";import{O as T,X as A,Y as x,aa as R,da as L,ea as E,fa as _,m as P,na as U,q as h,u as q}from"./chunk.BXYCMIKP.js";var s=222,k=2.07,D=7.03,Q={opencode:[.2,.225,.275],claude:[.54,.185,.068],codex:[.045,.2,.86],cursor:[.045,.05,.068],grok:[.25,.12,.52],ollama:[.3,.335,.4]},[F,j,S]=[10,156,4];function Z(m,c){let p=m.offsetWidth/s,f=W(s*S,(j-F)*S,n=>{n.scale(S,S),n.translate(0,-F),n.globalCompositeOperation="lighter",n.filter=`blur(${1.3*S}px)`,n.fillStyle="#00f",H(n,m.dataset.name,c.x+.4,c.y+1.6,c.size),n.filter="none";for(let r of m.querySelectorAll("h3, code, p")){let d=getComputedStyle(r),g=parseFloat(d.fontSize)/p;n.font=`${d.fontWeight-30} ${g}px ${d.fontFamily}`,n.letterSpacing=`${(parseFloat(d.letterSpacing)||0)/p}px`,n.fillStyle=r.localName==="h3"?"#f00":"#ff0";let{fontBoundingBoxAscent:v,fontBoundingBoxDescent:w}=n.measureText("x");n.fillText(r.textContent,r.offsetLeft/p,r.offsetTop/p+(parseFloat(d.lineHeight)/p-v-w)/2+v)}});return f.colorSpace=P,f}var G=`
  uniform vec3 place; uniform vec3 size;
  varying vec3 spot, face, own;
  void main() {
    own = normal;
    // A logo is lit where it stands on its card.
    spot = position * size + place;
    face = normalize(normal / size);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
  }`,X=`
  uniform vec3 color, lamp, eye; uniform float seed, unit;
  varying vec3 spot, face, own;
  float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float hum(vec2 p) {
    vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.), f.x), f.y);
  }`,ee=(m,c)=>new T({uniforms:{color:{value:m},seed:{value:c},unit:{value:1},ring:{value:0},map:{value:null},lamp:{value:new h},eye:{value:new h},place:{value:new h},size:{value:new h(1,1,1)}},vertexShader:G,fragmentShader:`
      ${X}
      uniform float ring; uniform sampler2D map;
      void main() {
        // From the card's top left corner, down and to the right.
        vec2 g = vec2(spot.x + .5, ${(k/2).toFixed(4)} - spot.y) * ${s}.;
        vec2 size = vec2(${s}., ${(k*s).toFixed(1)});
        vec3 to = (lamp - spot) * ${s}.; to.y = -to.y;
        vec3 V = normalize(eye - spot); V.y = -V.y;
        vec3 H = normalize(normalize(to) + V);
        float reach = 1. / (1. + dot(to.xy, to.xy) / 62000.);

        // Brushing runs across the card: long in x, a hair in y.
        float fine = clamp(unit * 1.4, 0., 1.);
        float grain = (hum(vec2(g.x * .035 + seed * 9., g.y * 2.6)) * .6 + hum(vec2(g.x * .16, g.y * 5.1 + seed)) * .4 - .5) * fine;
        vec3 N = normalize(vec3(0, grain * .34, 1));

        // Engraved waves on the lower half, each line a groove with a lit wall and a dark one.
        float x = g.x / ${s}.;
        float base = 236. + seed * 7.;
        float crest = base - 34. * sin(x * 3.3 + seed * 1.7) - 13. * sin(x * 7.1 + seed * 2.9);
        float ease = 1. - .55 * smoothstep(0., 190., g.y - crest);
        float line = (g.y - base + (base - crest) * ease) / 7.4;
        float w = fwidth(line), f = fract(line) - .5;
        float cut = smoothstep(.17 + w, .17 - w * .5, abs(f)) * smoothstep(-.4, .6, line);
        vec3 C = normalize(vec3(-.25 * sign(f), sign(f) * .95, 1));

        float sheen = pow(max(dot(N, H), 0.), 34.);
        float broad = pow(max(dot(N, H), 0.), 5.);
        vec3 tint = color * (1.06 - .62 * g.y / size.y);
        vec3 lit = tint * (.92 + grain * .2) + tint * broad * reach * 1.15 + mix(color, vec3(1), .42) * sheen * reach * .55;
        float glint = pow(max(dot(C, H), 0.), 7.);
        lit = mix(lit, lit * .45 + mix(color, vec3(.82, .87, 1.), .62) * (.24 + glint * reach * 2.1), cut);

        // The print, and the shade under the logo.
        vec2 at = vec2(x, (g.y - ${F}.) / ${j-F}.);
        vec3 ink = texture2D(map, clamp(at, 0., 1.)).rgb * step(.9, face.z);
        ink.r = smoothstep(.22, 1., ink.r); // as thin as the page would draw it
        lit *= 1. - .24 * ink.b;
        // Under the words the metal gets no brighter than they can be read on, 4.5 to 1 for the small ones.
        float bright = dot(pow(clamp(lit, 0., 1.), vec3(2.2)), vec3(.2126, .7152, .0722));
        float words = smoothstep(66., 104., g.y) * smoothstep(196., 150., g.y);
        lit *= mix(1., pow(min(1., .155 / max(bright, .001)), .4545), words);
        lit = mix(lit, mix(vec3(.98), vec3(.94, .95, .98), ink.g), ink.r);

        // A bright silver bevel that catches the light on the side that faces it.
        vec2 p = g - size * .5, q = abs(p) - size * .5 + 16.;
        float d = length(max(q, 0.)) + min(max(q.x, q.y), 0.) - 16.;
        vec2 away = q.x > 0. && q.y > 0. ? normalize(q) * sign(p) : q.x > q.y ? vec2(sign(p.x), 0) : vec2(0, sign(p.y));
        float edge = max(smoothstep(2.4 + 1. / unit, 1., -d), step(face.z, .9));
        float facing = max(dot(normalize(to.xy + 1e-4), away), 0.);
        float rim = .30 + 1.5 * facing * facing * reach + .5 * smoothstep(.3, 1., -away.y) + .1 * grain;
        lit *= 1. - .5 * smoothstep(5., 2.4, -d) * (1. - edge);
        lit = mix(lit, vec3(.78, .84, .98) * rim * (face.z < .3 ? .55 : 1.), edge);
        lit = mix(lit, vec3(.88, .93, 1.), ring * smoothstep(5.6, 4.6, -d));
        gl_FragColor = vec4(lit, 1.);
      }`}),Y=(m,c)=>new T({uniforms:{...m,power:{value:c}},vertexShader:G,fragmentShader:`
      ${X}
      uniform float power;
      void main() {
        vec3 to = lamp - spot;
        float reach = 1. / (1. + dot(to.xy, to.xy) * .8);
        float grain = hum(vec2(spot.x * 9., spot.y * 560.)) - .5;
        vec2 out_ = normalize(own.xy + 1e-5);
        float side = dot(out_, normalize(to.xy + vec2(-.12, .5)));
        float top = smoothstep(.55, .95, own.z);
        float lit = mix(.56 + .5 * side, .86 + .14 * reach + grain * .05, top);
        gl_FragColor = vec4(vec3(.875, .894, .95) * power * lit, 1.);
      }`}),le={fov:9,pad:{x:0,y:-.006},build(m,c){let p=c.element,f=[...p.querySelectorAll(".card")].map((t,a)=>{let l=t.dataset.name,i=ee(Q[l],a*.83),e=A(m.card,{card:i}),o={value:new h},y={value:new h},u={...i.uniforms,place:o,size:y},b=A(m[`logo-${l}`],{logo:Y(u,1),"logo-dim":Y(u,.42)});e.add(b);let $=new q().add(new q().add(e));return e.children[0].renderOrder=a*2,e.children[0].onBeforeRender=z=>z.clearDepth(),b.children.forEach(z=>z.renderOrder=a*2+1),c.scene.add($),{element:t,holder:$,body:e,logo:b,slab:i,place:o,size:y,i:a,open:new E(0,62,9.6),lift:new E(0,210,21),part:new E(0,120,18),lean:new _,ring:new L(0,16)}}),n={x:new L(.5,7),y:new L(.12,7),held:!1},r=1,d=null,g=null,v=null,w=x?0:1/0,M="",V=({clientX:t,clientY:a})=>{let l=document.elementFromPoint(t,a)?.closest(".card");return f.find(i=>i.element===l)??null},B=t=>{let a=p.getBoundingClientRect();n.held=!x,n.x.goal=(t.clientX-a.left)/a.width,n.y.goal=(t.clientY-a.top)/a.height,d=t.pointerType==="touch"?null:V(t),d!==v&&(v=null)},N=t=>{v=t===g?t:null,g=t===g?null:t},J=()=>(d=null,n.held=!1);p.addEventListener("pointermove",B),p.addEventListener("pointerdown",B);for(let t of["pointerleave","pointercancel"])p.addEventListener(t,J);addEventListener("click",t=>N(p.contains(t.target)?V(t):null)),f.forEach((t,a)=>{t.element.tabIndex=a?-1:0,t.element.addEventListener("focus",()=>{t.element.matches(":focus-visible")&&(t.ring.goal=1)}),t.element.addEventListener("blur",()=>t.ring.goal=0),t.element.addEventListener("keydown",l=>{l.key==="Enter"||l.key===" "?(l.preventDefault(),l.repeat||N(t)):l.key==="Escape"&&(g=null);let i=f[a+({ArrowRight:1,ArrowDown:1,ArrowLeft:-1,ArrowUp:-1}[l.key]??0)];if(!(!i||i===t)){l.preventDefault();for(let e of f)e.element.tabIndex=e===i?0:-1;i.element.focus({focusVisible:!0})}})});let K=new h,I=new h;return{layout(t,a){U(c.camera,a.height),r=f[0].element.offsetWidth/s;let l=getComputedStyle(f[0].element),i={size:46,x:parseFloat(l.paddingLeft)/r+23,y:parseFloat(l.paddingTop)/r+23},e=`${l.paddingLeft} ${r}`;for(let o of f){let y=getComputedStyle(o.element);o.turn=Number(y.getPropertyValue("--at"))*(parseFloat(y.getPropertyValue("--step"))||7.5)*Math.PI/180,o.row=o.element.offsetTop,o.holder.scale.setScalar(r*s),o.holder.position.set(0,t.height/2-o.row-r*s*D,0),o.holder.children[0].position.y=D-k/2,o.slab.uniforms.unit.value=r,o.place.value.set(i.x/s-.5,k/2-i.y/s,.03),o.size.value.set(i.size/s,i.size/s,.5),o.logo.position.copy(o.place.value),o.logo.scale.copy(o.size.value),e!==M&&(o.slab.uniforms.map.value?.dispose(),o.slab.uniforms.map.value=Z(o.element,i))}M=e},late(){w=0;for(let{open:t}of f)t.value=1},update({now:t,step:a}){w===1/0&&scrollY+innerHeight>c.box.y+c.box.height*.55&&(w=t);let l=g??(x||d===v?null:d),i=l??d;n.held||(n.x.goal=i?i.element.getBoundingClientRect().x/c.box.width+.03:.5+(x?.2:.42*Math.sin(t/2600)),n.y.goal=.2+(x?-.1:.1*Math.cos(t/1900))),n.x.step(a),n.y.step(a);for(let e of f){e.open.goal=t>=w+e.i*38?1:0,e.open.step(a),e.lift.goal=l===e?1:0,e.lift.step(a),e.ring.step(a);let o=l&&l!==e&&l.row===e.row?e.i-l.i:0;e.part.goal=o?Math.sign(o)*(o>0?.034:.016)*.55**(Math.abs(o)-1):0,e.part.step(a);let y=e.turn*e.open.value+e.part.value;e.holder.rotation.z=-y;let u=c.box,b=u.x+u.width/2+Math.sin(e.turn)*r*s*(D-.9);e.lean.step({x:b-r*s/2,y:u.y+e.row,width:r*s,height:r*s*1.5},a,3);let[$,z,C]=[e.lean.x.value,e.lean.y.value,e.lift.value],O=.25+.75*R(C,0,1.2);e.body.rotation.set(z*.11*O-.02,$*.19*O,0),e.body.position.set(0,C*.15,C*.1),e.body.updateWorldMatrix(!0,!1),e.body.worldToLocal(I.set((n.x.value-.5)*u.width,(.5-n.y.value)*u.height,r*210)),e.slab.uniforms.lamp.value.copy(I),e.slab.uniforms.eye.value.copy(e.body.worldToLocal(K.copy(c.camera.position))),e.slab.uniforms.ring.value=e.ring.value}return!x}}}};export{le as cards};
