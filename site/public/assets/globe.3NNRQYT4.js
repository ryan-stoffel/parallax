/*! three.js, MIT license. Its notice is at /licenses.txt */
import{b as Ye}from"./chunk.4JN3DQ6O.js";import{a as Je,b as Qe}from"./chunk.HVIE2QPT.js";import{a as Re,b as je,d as se,e as le,n as ke,o as ce,p as De,r as He,s as de}from"./chunk.B4D6GU3F.js";import{B as _,D as _e,L as Ge,M as Te,O as G,S as Le,V as $e,X as W,Y as x,_ as pe,aa as d,ba as O,c as Oe,ca as me,da as he,e as Be,f as Ce,fa as Ue,ga as fe,ha as We,ia as Xe,ka as qe,la as ue,o as ne,oa as Ke,q as p,t as Ne,u as re,v as Ve,x as Ie,y as ie,z as Pe}from"./chunk.BXYCMIKP.js";var it=16e3,st=[18,48],lt=[[-104,44],[-58,-11],[36,-6],[78,20],[132,-24],[106,40],[-172,32]],ct=[["Run tests","All pass"],["Ship it","Merged"],["Fix login","Fixed"]],[ve,w,A,X,B,xe]=[1.1,2.1,3.2,4.2,5.5,7.3],[dt,pt]=[1.04,.44],Ze=(s,t)=>{let[m,l]=[s*Math.PI/180,t*Math.PI/180];return new p(Math.cos(l)*Math.sin(m),Math.sin(l),Math.cos(l)*Math.cos(m))},et="float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - .5;",tt="uniform vec3 home, away; uniform vec2 rings[2];",mt=s=>new G({uniforms:s,vertexShader:"varying vec3 own, turned; void main() { own = position; turned = normalize(normalMatrix * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }",fragmentShader:`
      ${tt} varying vec3 own, turned;
      float mark(vec3 at, vec3 end, float size) {
        float d = acos(clamp(dot(at, end), -1., 1.)), w = fwidth(d);
        return smoothstep(w, -w, abs(d - size) - .003) + smoothstep(w, -w, d - size * .32) + .55 * exp(-d * d / (size * size * 5.));
      }
      void main() {
        vec3 at = normalize(own), N = normalize(turned);
        float edge = pow(1. - clamp(N.z, 0., 1.), 3.2);
        float sky = .5 + .5 * dot(N, normalize(vec3(-.35, .85, .4)));
        vec3 c = mix(vec3(.012, .02, .06), vec3(.035, .065, .2), sky);
        c += vec3(.16, .34, 1.) * edge * mix(.12, .85, sky);
        c += vec3(.34, .55, 1.) * mark(at, home, .075) + vec3(1., .44, .24) * mark(at, away, .055);
        for (int i = 0; i < 2; i++) {
          float d = acos(clamp(dot(at, i == 0 ? home : away), -1., 1.)) - rings[i].x;
          c += (i == 0 ? vec3(.2, .4, 1.) : vec3(1., .4, .2)) * exp(-d * d * 500.) * rings[i].y * .5;
        }
        ${et}
        gl_FragColor = vec4(c + n / 255., 1.);
      }`});function ht(s,t){let m=new Float32Array(s.length*3);s.forEach((h,a)=>{let[i,N]=[1-(2*h+1)/it,h*Math.PI*(3-Math.sqrt(5))],V=Math.sqrt(1-i*i);m.set([V*Math.sin(N),i,V*Math.cos(N)],a*3)});let l=new Le;l.setAttribute("position",new ie(new Float32Array([-1,-1,0,1,-1,0,1,1,0,-1,1,0]),3)),l.setIndex([0,1,2,0,2,3]),l.setAttribute("spot",new _e(m,3)),l.instanceCount=s.length;let C=new G({blending:Oe,blendSrc:Be,blendDst:Ce,depthWrite:!1,uniforms:t,vertexShader:`
      ${tt} attribute vec3 spot; varying vec2 p; varying vec3 c;
      void main() {
        p = position.xy;
        vec3 x = normalize(cross(vec3(0., 1., 0.), spot)), y = cross(spot, x);
        vec3 N = normalize(normalMatrix * spot);
        vec4 at = modelViewMatrix * vec4(spot, 1.);
        float facing = clamp(dot(N, normalize(-at.xyz)), 0., 1.);
        float sky = .5 + .5 * dot(N, normalize(vec3(-.35, .85, .4)));
        c = mix(vec3(.09, .19, .72), vec3(.3, .48, 1.), sky) * smoothstep(0., .45, facing);
        float grow = 1.;
        for (int i = 0; i < 2; i++) {
          float a = acos(clamp(dot(spot, i == 0 ? home : away), -1., 1.)), d = a - rings[i].x;
          float wave = exp(-d * d * 160.) * rings[i].y;
          float near = exp(-a * a * 26.) * .75;
          c = mix(c, i == 0 ? vec3(.66, .8, 1.) : vec3(1., .5, .28), clamp(wave + near, 0., 1.) * smoothstep(0., .3, facing));
          grow += wave * .45;
        }
        gl_Position = projectionMatrix * modelViewMatrix * vec4(spot * 1.002 + (x * p.x + y * p.y) * .0089 * grow, 1.);
      }`,fragmentShader:`
      varying vec2 p; varying vec3 c;
      void main() {
        float d = length(p), w = fwidth(d);
        float cover = smoothstep(1., 1. - max(w * 1.4, .05), d);
        gl_FragColor = vec4(c * cover, cover);
      }`}),r=new _(l,C);return r.frustumCulled=!1,r.renderOrder=-3,r}function ft(){let s={a:{value:new p},h:{value:new p},light:{value:new p(-1,1,0)},hue:{value:new Ve}},t=96,m=new Float32Array((t+1)*6),l=[];for(let a=0;a<=t;a++)m.set([a/t,-1,0,a/t,1,0],a*6);for(let a=0;a<t;a++)l.push(a*2,a*2+1,a*2+2,a*2+1,a*2+3,a*2+2);let C=new Pe().setAttribute("position",new ie(m,3)).setIndex(l),r=new G({...le,transparent:!1,side:2,uniforms:s,vertexShader:`
      uniform vec3 a, h; varying vec2 p;
      vec3 at(float s) {
        float turn = acos(clamp(dot(a, h), -1., 1.));
        vec3 dir = (a * sin((1. - s) * turn) + h * sin(s * turn)) / sin(turn);
        return dir * (${dt.toFixed(2)} + ${pt.toFixed(2)} * turn / 1.6 * sin(3.14159 * s));
      }
      void main() {
        p = position.xy;
        vec4 v = modelViewMatrix * vec4(at(p.x), 1.), next = modelViewMatrix * vec4(at(p.x + .004), 1.);
        v.xyz += normalize(cross(next.xyz - v.xyz, v.xyz)) * p.y * .07;
        gl_Position = projectionMatrix * v;
      }`,fragmentShader:`
      uniform vec3 light, hue; varying vec2 p;
      void main() {
        float x = abs(p.y), w = fwidth(x);
        float core = smoothstep(.055 + w, .055 - w * .5, x), soft = exp(-x * 5.) * (1. - x);
        // The light is brightest at its head, with a tail behind it.
        float behind = (light.x - p.x) * light.y;
        float tail = step(0., behind) * exp(-behind * 5.5) + exp(-behind * behind * 2600.);
        float head = exp(-behind * behind * 5200.) * exp(-x * x * 14.);
        vec3 c = vec3(.2, .4, 1.) * (core * .75 + soft * .22);
        c += (hue * (core * 1.4 + soft * .9) * tail + mix(hue, vec3(1.), .65) * head * 1.3) * light.z;
        gl_FragColor = vec4(min(c, 1.), 0.);
        ${se}
      }`}),h=new _(C,r);return h.frustumCulled=!1,h.renderOrder=-1,{mesh:h,uniforms:s}}var ut=()=>new _(new Ge(3.4,3.4),new G({...le,transparent:!1,vertexShader:"varying vec2 at; void main() { at = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }",fragmentShader:`
      varying vec2 at;
      void main() {
        float d = max(length(at) - .99, 0.), up = .5 + .5 * dot(normalize(at), normalize(vec2(-.35, .85)));
        ${et}
        vec3 c = vec3(.13, .28, 1.) * (exp(-d * 16.) * .62 + exp(-d * 4.6) * .3 * smoothstep(.7, .2, d)) * mix(.3, 1., up);
        gl_FragColor = vec4(max(c + n / 255. * smoothstep(.7, .5, d), 0.), 0.);
        ${se}
      }`})),zt={fov:18,pad:{x:.22,y:.1},build(s,t){let{titanium:m,bezel:l,void:C}=ke,r=W(s.phone,{titanium:m,bezel:l,void:C,"phone-screen":ce(ue("phone-thread"))}),h=W(s.phone.filter(e=>e.material==="phone-screen"),{"phone-screen":He(.12)});h.position.z=.002,r.add(h),r.scale.setScalar(.33);let a=ce(ue("laptop-orchestrator")),i=W(s.laptop,De(a)),N=i.getObjectByName("lid");N.rotation.x=-Math.PI/2-.26,Ye(N,.035);let V=new Ie().setFromObject(i);i.scale.setScalar(.74/(V.max.x-V.min.x));let q={home:{value:Ze(...st)},away:{value:new p},rings:{value:[new ne,new ne]}},{home:{value:K},away:{value:T},rings:{value:we}}=q,ge=new _(new Te(1,96,64),mt(q));ge.renderOrder=-4;let L=new re().add(ge);qe(fetch($e["land.bin"]).then(async e=>{e.ok&&(L.add(ht(new Uint16Array(await e.arrayBuffer()),q)),pe.dirty=!0)}));let I=ft(),[$,R]=[de(Re,.6,1.9,1.5),de(je,.3,1.3,1.5)],Y=ut();Y.position.z=-.12,Y.renderOrder=-5,I.mesh.onAfterRender=e=>e.clearDepth();for(let e of[$,R])e.material.transparent=e.material.depthTest=!1,e.renderOrder=-2;let ot=Je(),P=ct.map(e=>e.map((g,c)=>Qe(g,c?16734758:4156927,ot))),at=new re().add(Y,L,$,R,i,r,I.mesh,...P.flat().map(({mesh:e})=>e));t.scene.add(at);for(let{mesh:e}of P.flat())e.material.depthTest=!1,e.renderOrder=6;let j=lt.map(e=>Ze(...e)),nt=e=>{let[g,c]=[Math.floor(e),e-Math.floor(e)],[y,f,b,u]=[-1,0,1,2].map(n=>j[((g+n)%j.length+j.length)%j.length]),v=n=>.5*(2*f[n]+(b[n]-y[n])*c+(2*y[n]-5*f[n]+4*b[n]-u[n])*c*c+(3*f[n]-y[n]-3*b[n]+u[n])*c**3);return T.set(v("x"),v("y"),v("z")).normalize()},M=new Ue,J=new he(0,5),E=new he(0,6),z=0,ye=0,be=0,Q=1,o=x?w-.45:0,Me=0,k=!1,Z=1,F=null,ze=.5,Se=Xe(t.element);t.element.addEventListener("pointerdown",e=>{F={x:e.clientX,base:z},t.element.setPointerCapture(e.pointerId)}),t.element.addEventListener("pointermove",e=>{F&&(z=F.base-(e.clientX-F.x)/t.box.width*2.4,o=Math.min(o,B),pe.dirty=!0)});for(let e of["pointerup","pointercancel","lostpointercapture"])t.element.addEventListener(e,()=>F=null);let[Ae,ee,D,Ee,te]=[new p,new p,new p,new p,new Ne],H=({mesh:e,wide:g},c,y,f,b)=>{let u=O(d((o-y)/.28))*(1-O(d((o-f+.25)/.25)));e.visible=u>.01;let v=k?.4:.3,n=Z*.42-g*v/2;e.position.set(d(c.position.x,-n,n),c.position.y+b,c.position.z+.3),e.scale.setScalar(u*v),e.material.uniforms.shown.value=d(u*1.6-.4)};return{layout(e){k=e.width<560,Z=k?2.47:2.4,Ke(t.camera,new p(0,k?.19:.02,.1),0,Z*(1+2*t.pad.x))},late(){o=w-.14,E.value=1,ze=fe(t.box)},update({step:e}){M.step(t.box,e),Se.on||(ye+=e),!x&&!Se.on&&!F&&We(t.box)>.25&&(o+=e),o>=xe&&(o-=xe,z=Q,Me+=1),o<B?(be=z,Q=Math.floor(z+.4)+1):z=me(be,Q,O((o-B)/(xe-B))),J.goal=z+(x?0:(fe(t.box)-ze)*1.3),J.step(e),nt(J.value),Ae.addVectors(K,T).normalize(),ee.crossVectors(K,T).normalize(),D.copy(Ae).addScaledVector(ee,-Math.tanh(ee.y*3)*.5).normalize(),L.rotation.set(Math.asin(D.y)+M.y.value*.06,-Math.atan2(D.x,D.z)+M.x.value*.1,0),te.copy(L.rotation);let[g,c]=[I.uniforms.h.value.copy(K).applyEuler(te),I.uniforms.a.value.copy(T).applyEuler(te)],y=ae=>x?0:Math.sin(ye*.9+ae)*.012;r.position.copy(c).multiplyScalar(1.24),r.position.y+=y(0),r.position.z+=.22,r.rotation.set(-.06+M.y.value*.08,d(-c.x*.5,-.4,.4)+M.x.value*.12,d(-c.x*.12,-.1,.1)),i.position.copy(g).multiplyScalar(1.12),i.position.y+=y(2)-.16,i.position.z+=.2,i.rotation.set(.2+M.y.value*.06,d(-g.x*.45,-.4,.4)+M.x.value*.1,0);let f=d((o-ve)/(w-ve)),b=d((o-A)/(X-A)),{light:u,hue:v}=I.uniforms;o<A?(u.value.set(O(f)*1.3,1,f>0&&f<1?1:0),v.value.setRGB(.42,.62,1)):(u.value.set(1-O(b)*1.3,-1,b<1?1:0),v.value.setRGB(1,.42,.2));let n=o>w-.15&&o<B;E.goal=n?1:0,E.step(e),x&&(E.value=1);let Fe=n?Math.exp(-(o-w+.15)*1.6):0;a.color.setScalar(me(.4,1.1,E.value)+Fe*.5),$.material.uniforms.power.value=.5+.2*E.value+.5*Fe,$.position.copy(i.position).add(Ee.set(0,.2,-.25));let S=d((o-X)/1.4);R.material.uniforms.power.value=.2+(S>0&&S<1?.35*(1-S):0),R.position.copy(r.position).add(Ee.set(0,0,-.2));let U=d((o-w+.1)/1.7);we[0].set(U*1.5,U>0&&U<1?(1-U)**1.5:0),we[1].set(S*.9,S>0&&S<1?(1-S)**1.5:0);let[rt,oe]=P[Me%P.length];for(let{mesh:ae}of P.flat())ae.visible=!1;return o<A?H(rt,r,x?-1:.05,x?9:ve+.1,.39):o<X-.1?H(oe,i,w+.2,A+.1,.62):H(oe,r,X-.05,B,.39),o>=w+.2&&o<A&&H(oe,i,w+.2,A+.1,.62),!x}}}};export{zt as globe};
