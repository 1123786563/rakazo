// rk-report-1. Untrusted input selects sections only. Server facts supply every visible value.
export const catalogId = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";
export const choices = { table: "对比表", brief: "摘要" };

function demand(ok) {
  if(!ok) throw Error("invalid_surface");
}
function equal(a,b) {
  if(a===b) return true;
  if(!a||!b||typeof a!=="object"||typeof b!=="object"||Array.isArray(a)!==Array.isArray(b)) return false;
  const keys=Object.keys(a);
  return keys.length===Object.keys(b).length && keys.every(k=>Object.hasOwn(b,k)&&equal(a[k],b[k]));
}
export function project(facts,proposal) {
  if (!facts.visible) return null;
  const sections=proposal??[];
  const {surfaceId}=facts.target;
  const root={id:"root",component:"Column",children:[]};
  const nodes=[root];
  const text=(id,value)=>({id,component:"Text",text:value});
  function row(value){nodes.push(value);root.children.push(value.id)}
  row(text("heading","竞品研究"));
  // Keep visible progress and ordinary pending input even when the model omits them.
  row(text("progress","已核对 "+facts.sources.length+" / "+facts.total+" 份资料"));
  if(sections.includes("sources")) {
    for(const [i,source] of facts.sources.entries()) row(text("source"+i,source));
  }
  if(facts.selected) row(text("result","报告格式已选为"+choices[facts.selected]));
  else if (facts.ordinaryQuestion) {
    row(text("question","选择报告格式"));
    for(const [id,label] of Object.entries(choices)){
      row({id,component:"Button",child:id+"Label",action:{event:{name:"chooseFormat"}}});
      nodes.push(text(id+"Label",label));
    }
  }
  return [
    {version:"1.0",createSurface:{surfaceId,catalogId}},
    {version:"1.0",updateComponents:{surfaceId,components:nodes}},
  ];
}

// The client pins the permitted component graph to the authorized snapshot.
// No generic patch interpreter or dynamic functions are exposed to input.
export function checked(ops,facts,sections){
  demand(facts.visible&&facts.target.profile==="rk-report-1"&&Array.isArray(ops)&&ops.length===2);
  demand(new TextEncoder().encode(JSON.stringify(ops)).length<=8192);
  const nodes=ops[1]?.updateComponents?.components;
  demand(Array.isArray(nodes)&&nodes.length<=12&&facts.sources.length<=3);
  demand(nodes.every(n=>n.component!=="Text"||(typeof n.text==="string"&&n.text.length<=120&&!/[<>\u0000-\u001f]/.test(n.text))));
  demand(equal(ops,project(facts,sections)));
  return ops;
}

export const activityType="a2ui-surface";
export function activity(facts,sections,previous) {
  const {target}=facts;
  const ops=checked(project(facts,sections),facts,sections);
  const fields={messageId:target.surfaceId,activityType,metadata:{...target,eventId:target.surfaceId+"/"+target.revision}};
  if (!previous) return {type:"ACTIVITY_SNAPSHOT",...fields,content:{a2ui_operations:ops},replace:true};
  return {type:"ACTIVITY_DELTA",...fields,patch:[{op:"replace",path:"/a2ui_operations",value:ops}]};
}

export function reader() {
  let current;
  const clear=()=>{current=undefined};
  return {clear,peek:()=>current,apply(event,facts,sections){
    try{
      const t=facts.target;
      const m=event.metadata;
      demand(facts.visible&&m&&event.activityType===activityType&&event.messageId===t.surfaceId);
      demand(equal(m,{...t,eventId:t.surfaceId+"/"+t.revision}));
      const snapshot=event.type==="ACTIVITY_SNAPSHOT";
      demand(snapshot||event.type==="ACTIVITY_DELTA");
      if(current){
        demand(equal({...current.target,revision:t.revision},t));
        if(current.target.revision===t.revision){
          demand(equal(current.ops,checked(project(facts,sections),facts,sections)));
          demand(equal(event,activity(facts,sections,!snapshot)));
          return "duplicate";
        }
        demand(t.revision>current.target.revision);
      }
      if(!snapshot)demand(current && t.revision===current.target.revision+1);
      demand(equal(event,activity(facts,sections,!snapshot)));
      const ops = snapshot?event.content.a2ui_operations:event.patch[0].value;
      current=structuredClone({target:t,ops:checked(ops,facts,sections)});
      return "accepted";
    }catch{clear();return "reload"}
  }};
}
