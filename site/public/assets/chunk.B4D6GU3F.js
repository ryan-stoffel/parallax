/*! three.js, MIT license. Its notice is at /licenses.txt */
import{A,B as M,C as j,E as G,L as _,O as $,P as V,c as F,d as B,e as x,h as D,i as I,j as T,l as O,n as C,o as b,v as y}from"./chunk.BXYCMIKP.js";var J=2051583,W=16730655,oe=16724749,L="gl_FragColor.a = max(gl_FragColor.a, max(gl_FragColor.r, max(gl_FragColor.g, gl_FragColor.b)));",q={blending:F,blendEquation:B,blendSrc:x,blendDst:x,blendSrcAlpha:x,blendDstAlpha:x,depthWrite:!1,transparent:!0};function w(e,t,{uniforms:a={},head:o="",color:r="",rough:i="",bump:l="",glow:n="",last:s=""}){return e.onBeforeCompile=c=>{Object.assign(c.uniforms,a),c.vertexShader=c.vertexShader.replace("#include <common>",`#include <common>
varying vec3 spot; varying vec3 face;`).replace("#include <begin_vertex>",`#include <begin_vertex>
spot = position; face = normal;`),c.fragmentShader=c.fragmentShader.replace("#include <common>",`#include <common>
varying vec3 spot; varying vec3 face;
${o}`).replace("#include <color_fragment>",`#include <color_fragment>
${r}`).replace("#include <roughnessmap_fragment>",`#include <roughnessmap_fragment>
${i}`).replace("#include <normal_fragment_maps>",`#include <normal_fragment_maps>
${l}`).replace("#include <emissivemap_fragment>",`#include <emissivemap_fragment>
${n}`).replace("#include <opaque_fragment>",`${s}
#include <opaque_fragment>`).replace("#include <dithering_fragment>",`#include <dithering_fragment>
${e.blending===F?`gl_FragColor.a = 0.; ${L}`:""}`)},e.customProgramCacheKey=()=>t,e.with=a,e}function P(e,t,a,o=1){let r=new Float32Array(e*e);for(let s=0;s<e;s++)for(let c=0;c<e;c++)r[s*e+c]=a(c,s);let i=new Uint8Array(e*e*4),l=(s,c)=>r[(c+e)%e*e+(s+e)%e];for(let s=0;s<e;s++)for(let c=0;c<e;c++){let f=(l(c-1,s)-l(c+1,s))*t,u=(l(c,s-1)-l(c,s+1))*t,h=Math.sqrt(f*f+u*u+1),g=(s*e+c)*4;i[g]=127.5+127.5*f/h,i[g+1]=127.5+127.5*u/h,i[g+2]=127.5+127.5/h,i[g+3]=255*Math.min(l(c,s),1)}let n=new j(i,e,e,O);return n.wrapS=n.wrapT=D,n.magFilter=I,n.minFilter=T,n.generateMipmaps=!0,n.anisotropy=8,n.channel=o,n.needsUpdate=!0,n}var N=7,H=()=>(N=N*16807%2147483647)/2147483647;function k(e,t){let a=Float32Array.from({length:t*t},H),o=n=>n*n*(3-2*n),r=(n,s)=>a[s%t*t+n%t],i=new Float64Array(t+1),l;return(n,s)=>{if(s!==l){let h=s/e*t,g=Math.floor(h),R=o(h-g);for(let v=0;v<=t;v++)i[v]=r(v,g)*(1-R)+r(v,g+1)*R;l=s}let c=n/e*t,f=Math.floor(c),u=o(c-f);return i[f]*(1-u)+i[f+1]*u}}var E=e=>{let t;return()=>t??=e()},Y=E(()=>{let[e,t,a]=[k(512,60),k(512,110),k(512,190)],o=P(512,2.4,(r,i)=>Math.abs(e(r,i)-.5)*.9+Math.abs(t(r,i)-.5)*.7+a(r,i)*.2);return o.repeat.set(2,2),o}),K=E(()=>{let e=Float32Array.from({length:256},H),t=k(256,32),a=P(256,.8,(o,r)=>e[r]*.6+t(o/8,r)*.4);return a.repeat.set(.5,2.5),a}),ae=E(()=>P(128,9,(e,t)=>{let[a,o]=[(e+t)/128*2,(e-t)/128*2],r=(Math.floor(a)+Math.floor(o))%2===0,[i,l]=r?[o,a]:[a,o],[n,s]=[i-Math.floor(i),l-Math.floor(l)];return Math.sqrt(1-(2*n-1)**2)*(.62+.38*Math.sin(Math.PI*s))},0));function Q(e,t,a,o,r){let i=document.getElementById(t),[l,n,s,c]=i.getAttribute("viewBox").split(/\s+/).map(Number),f=r/Math.max(s,c);e.save(),e.translate(a-(l+s/2)*f,o-(n+c/2)*f),e.scale(f,f);for(let u of i.querySelectorAll("path"))e.globalAlpha=Number(u.getAttribute("fill-opacity")??1),e.fill(new Path2D(u.getAttribute("d")),u.getAttribute("fill-rule")??"nonzero");e.restore()}function X(e,t,a,o){let r=o/19,i=l=>{let n=new Path2D;return n.arc(t+(l-12)*r,a+(l-12)*r,7*r,0,Math.PI*2),n};e.fillStyle="#79a5ff",e.fill(i(9.5)),e.fillStyle="#ff330d",e.fill(i(14.5)),e.save(),e.clip(i(9.5)),e.fillStyle="#fff",e.fill(i(14.5)),e.restore()}function Z(e,t,a){let o=document.createElement("canvas");o.width=e,o.height=t,a(o.getContext("2d"),e,t);let r=new G(o);return r.flipY=!1,r.colorSpace=C,r.anisotropy=8,r}var z=(e,t,a)=>Z(Math.round(a*t),a,o=>{o.scale(a/512,a/512);let[r,i]=[512*t,512];o.fillRect(0,0,r,i),o.fillStyle=o.strokeStyle="#fff";let[l,n]=[r/2,i/2];e==="mark"?X(o,l,n,236):e==="return"?(o.lineWidth=27,o.lineCap=o.lineJoin="round",o.stroke(new Path2D(`M${l+90} ${n-72}V${n+26}H${l-90}M${l-34} ${n-30}L${l-90} ${n+26}L${l-34} ${n+82}`))):e==="back"?(o.lineWidth=24,o.lineCap=o.lineJoin="round",o.stroke(new Path2D(`M${l+88} ${n}H${l-88}M${l-34} ${n-56}L${l-88} ${n}L${l-34} ${n+56}`))):e.length===1?(o.font="500 236px Sora, sans-serif",o.textAlign="center",o.fillText(e,l,n+84)):Q(o,e,l,n,188)}),m=(e,t,a)=>new V({color:e,roughness:t,...a}),d=(e,t,a)=>m(e,t,{metalness:1,...a}),S=(e,t=1)=>new A({color:new y(e).multiplyScalar(t)});function ne({what:e,wide:t=1,color:a=1581372,under:o=J,reach:r=0,ink:i=.8,fine:l=512}){let n=m(a,.5,{normalMap:Y(),normalScale:new b(.34,.34),clearcoat:.3,clearcoatRoughness:.4,map:e?z(e,t,l):null});return w(n,e?"legend":"blank",{uniforms:{under:{value:new y(o)},reach:{value:r},ink:{value:i},hot:{value:0}},head:"uniform vec3 under; uniform float reach, ink, hot;",color:`
      vec3 print = vec3(0.);
      #ifdef USE_MAP
        print = texture2D(map, vMapUv).rgb * step(.5, face.z);
        diffuseColor.rgb = mix(diffuse, print * .3, max(print.r, max(print.g, print.b)));
      #endif`,glow:`
      float low = exp(-spot.z * 6.) * (1. - smoothstep(.3, .8, face.z));
      // Light from behind catches the back of the lip.
      float crest = smoothstep(.08, .5, face.y) * smoothstep(.4, .6, spot.z) * (1. - smoothstep(.86, 1., face.z));
      totalEmissiveRadiance += mix(vec3(.42, .55, 1.), under, .35) * crest * 1.3;
      totalEmissiveRadiance += under * (reach + hot * .5) * low + print * (ink + hot * .5) + under * hot * .03;`,last:"outgoingLight *= mix(.42, 1., smoothstep(-.02, .36, spot.z + reach * .25));"})}var ee=e=>`
  uniform vec4 stands[${e}];
  uniform vec2 turns[${e}];
  float open(vec2 p, float soft) {
    float seen = 1.;
    for (int i = 0; i < ${e}; i++) {
      vec2 q = p - stands[i].xy;
      q = abs(vec2(q.x * turns[i].x + q.y * turns[i].y, q.y * turns[i].x - q.x * turns[i].y)) - stands[i].zw;
      float d = length(max(q, 0.)) + min(max(q.x, q.y), 0.);
      seen *= 1. - .95 * exp(-max(d, 0.) / soft);
    }
    return seen;
  }`,re=(e,t)=>w(m(659488,.5,{metalness:.5}),`tray${e.length}`,{uniforms:{stands:{value:e},turns:{value:e.map(()=>new b(1,0))},power:{value:t}},head:`${ee(e.length)} uniform float power;`,glow:"totalEmissiveRadiance += vec3(.02, .09, 1.) * power * open(spot.xy, .05);",last:"outgoingLight *= open(spot.xy, .1);"}),U=(e,t)=>w(d(e,t),"gray",{head:"float speck(vec2 p) { p = fract(floor(p) * vec2(.1031, .1130)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }",rough:`
      vec2 blast = (abs(face.y) > .5 ? spot.xz : spot.xy) * 1100.;
      float grit = (speck(blast) - .5) * (1. - smoothstep(.45, 1.3, fwidth(blast.x) + fwidth(blast.y)));
      roughnessFactor += grit * .1;`,last:`
      outgoingLight = mix(vec3(dot(outgoingLight, vec3(.2126, .7152, .0722))), outgoingLight, .3);
      outgoingLight *= mix(.3, .92, smoothstep(-.9, .75, spot.z - spot.x * .35)) * (1. + grit * .1);
      // Too thin to draw from far off, so it fades there.
      float lip = smoothstep(.15, .45, abs(face.y)) * (1. - smoothstep(.7, .95, abs(face.y))) * (1. - smoothstep(.25, .8, fwidth(face.y)));
      outgoingLight += vec3(.5, .56, .68) * lip * .5;`}),p=new Proxy({rail:()=>d(3884904,.4,{normalMap:K(),normalScale:new b(.25,.25)}),steel:()=>d(11121868,.3),navy:()=>d(4609407,.34),aluminum:()=>U(10131606,.44),titanium:()=>d(11844811,.24),gold:()=>d(14721104,.28),pad:()=>U(8223609,.38),notch:()=>d(5923444,.4),void:()=>m(131847,.55),rubber:()=>m(3883085,.45,{clearcoat:.3,clearcoatRoughness:.45}),bezel:()=>m(131588,.12,{clearcoat:1,clearcoatRoughness:.05}),keyboard:()=>m(724243,.5),chassis:()=>w(d(2896192,.46,{envMapIntensity:.75}),"chassis",{last:"outgoingLight *= mix(.16, 1., pow(smoothstep(-.42, .4, spot.z), 1.6));"}),carrier:()=>d(2106938,.42),cobalt:()=>d(2380016,.36),accent:()=>m(W,.45),plastic:()=>m(263174,.85,{envMapIntensity:.25}),black:()=>S(0),legend:()=>S(11186884,.8),led:()=>S(12571903,2.4),lamp:()=>S(W,2.6)},{get:(e,t)=>typeof e[t]=="function"?e[t]=e[t]():e[t]});function le(e){return e.flipY=!1,e.colorSpace=C,e.anisotropy=16,new A({map:e,toneMapped:!1})}var ie=e=>({aluminium:p.aluminum,trackpad:p.pad,legend:p.legend,keys:p.keyboard,glass:p.bezel,menubar:p.black,screen:e??p.black,well:p.void,port:p.void,speaker:p.void,vent:p.void,black_plastic:p.plastic,rubber:p.plastic,chassis:p.chassis,carrier:p.carrier,bezel:p.cobalt,accent:p.accent,steel:p.steel,contact:p.steel,led:p.led,led_accent:p.lamp});function se(e,t,a){let o=new $({transparent:!0,premultipliedAlpha:!0,depthWrite:!1,uniforms:{half_:{value:new b(e,t)},soft:{value:a}},vertexShader:"varying vec2 at; void main() { at = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }",fragmentShader:`
      uniform vec2 half_; uniform float soft; varying vec2 at;
      void main() {
        float d = length(max(abs(at) - half_, 0.));
        gl_FragColor = vec4(0., 0., 0., .92 * exp(-d * d / (soft * soft)));
      }`}),r=new M(new _(2*e+a*6,2*t+a*6),o);return r.rotation.x=-Math.PI/2,r.renderOrder=2,r}var ce=e=>w(m(0,.06,{envMapIntensity:e,...q}),"glare",{});function pe(e,t,a,o=a){let r=new $({...q,uniforms:{color:{value:new y(e)},power:{value:t}},vertexShader:"varying vec2 at; void main() { at = uv * 2. - 1.; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }",fragmentShader:`
      uniform vec3 color; uniform float power; varying vec2 at;
      void main() {
        float d = clamp(1. - length(at), 0., 1.);
        float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - .5;
        // Fades evenly to the eye, and still counts as light when glass bends it.
        vec3 seen = max(pow(color, vec3(.4545)) * power * d * d * (3. - 2. * d) + n / 255., 0.);
        gl_FragColor = vec4(pow(seen, vec3(2.2)), 0.);
        #include <colorspace_fragment>
        ${L}
      }`});return new M(new _(a,o),r)}function fe(e,t){let a=new $({...q,uniforms:{color:{value:new y(e)},power:{value:0}},vertexShader:"varying vec2 at; void main() { at = uv * 2. - 1.; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }",fragmentShader:`
      uniform vec3 color; uniform float power; varying vec2 at;
      void main() {
        float d = length(at) * 1.25;
        float edge = 1. - smoothstep(.985, 1.005, d);
        float past = exp(-max(d - 1., 0.) * 9.) * (1. - smoothstep(1.1, 1.25, d));
        gl_FragColor = vec4(color * power * (edge * mix(.35, 1., d * d) + (1. - edge) * past * .35), 0.);
        #include <colorspace_fragment>
        ${L}
      }`});return new M(new _(t*2.5,t*2.5),a)}export{J as a,W as b,oe as c,L as d,q as e,w as f,ae as g,Q as h,Z as i,S as j,ne as k,ee as l,re as m,p as n,le as o,ie as p,se as q,ce as r,pe as s,fe as t};
