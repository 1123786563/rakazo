import { A2uiSurface } from "@a2ui/react";
import { MessageProcessor } from "@a2ui/web_core";
import { basicCatalog } from "@a2ui/web_core/catalogs/basic/v1";
import { AssistantRuntimeProvider, MessagePrimitive, ThreadPrimitive, useExternalStoreRuntime } from "@assistant-ui/react";
import { createRoot } from "react-dom/client";
import { useEffect, useMemo, useState } from "react";
import { reader } from "./profile.mjs";

const store=reader();
const send=(message)=>window.choose(message);
function Surface({data}) {
  const p=useMemo(()=>{
    const next=new MessageProcessor([basicCatalog],undefined,{unifiedOutbound:true,outboundListener:send});
    next.processMessages(data.ops);
    return next;
  },[data]);
  useEffect(()=>()=>p.dispose(),[p]);
  return <article aria-label="竞品研究进度"><A2uiSurface surface={p.getSurface(data.target.surfaceId)}/></article>;
}
const components={data:{by_name:{report:Surface}}};
function Message(){
  return <MessagePrimitive.Root><MessagePrimitive.Parts components={components}/></MessagePrimitive.Root>;
}
const convertMessage=x=>x;
function App(){
  const [messages,set]=useState([]);
  const runtime=useExternalStoreRuntime({messages,convertMessage,isRunning:false,onNew:async()=>{}});
  useEffect(()=>{
    window.deliver=(e,facts,sections)=>{
      const status=store.apply(e,facts,sections);
      const data=store.peek();
      if(status!=="duplicate") set(!data?[]:[{id:data.target.messageId,role:"assistant",content:[{type:"data",name:"report",data}]}]);
      return status;
    };
    return ()=>{store.clear();delete window.deliver};
  },[]);
  return <AssistantRuntimeProvider runtime={runtime}><ThreadPrimitive.Root>
    <ThreadPrimitive.Messages components={{AssistantMessage:Message}} />
    </ThreadPrimitive.Root></AssistantRuntimeProvider>;
}
createRoot(document.querySelector("main")).render(<App/>);
