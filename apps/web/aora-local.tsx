import React,{useState,useEffect} from 'react'
import {createRoot} from 'react-dom/client'
import {BotAvatar} from '../../packages/ui-web/src/bot-avatar'
import './src/styles.css'
const states=['idle','reading','writing','thinking','computer','working','waiting','error']
const names=['开心','阅读','写作','思考','搜索','工作','等待','困惑']
function Demo(){
const [n,set]=useState(0)
useEffect(()=>{const t=setInterval(()=>set(v=>(v+1)%8),2600);return()=>clearInterval(t)},[])
return [false,true].map(d=><section key={String(d)} style={{background:d?'#19191c':'white',color:d?'white':'#18181a',padding:24}}><h1 style={{fontSize:20,fontWeight:600}}>Aora Bot</h1><div style={{display:'grid',gridTemplateColumns:'repeat(4,1fr)',gap:12}}>{states.map((_,i)=><div key={i} style={{display:'grid',justifyItems:'center'}}><BotAvatar avatarSet="aora" size={80} identity={'sample'+i} color={['#FF781C','#1CC3B0','#A97EFE','#2A92FE'][i%4]} activity={states[(i+n)%8] as any}/>{names[(i+n)%8]}</div>)}</div></section>)}
createRoot(document.getElementById('root')!).render(<Demo/>)
