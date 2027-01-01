import {registerRootComponent} from 'expo';
import React,{useEffect,useState} from 'react';
import {View,Text,Pressable} from 'react-native';
import {BotAvatar} from './components/bots/bot-avatar';
const states=['idle','reading','writing','thinking','computer','working','waiting','error'] as const;
const names=['开心','阅读','写作','思考','搜索','工作','等待','困惑'];
function Demo(){
const [n,set]=useState(0),[play,toggle]=useState(true);
useEffect(()=>{if(play){const t=setInterval(()=>set(v=>(v+1)%8),3000);return()=>clearInterval(t)}},[play]);
return <View style={{flex:1,backgroundColor:'#fff',paddingTop:72}}>
<View style={{flexDirection:'row',justifyContent:'space-between',alignItems:'center',paddingHorizontal:24,paddingBottom:16}}><Text style={{fontSize:26,fontWeight:'700'}}>Aora Bot</Text><Pressable onPress={()=>toggle(!play)} hitSlop={12}><Text style={{fontSize:16}}>{play?'暂停':'播放'}</Text></Pressable></View>
{[false,true].map(d=><View key={String(d)} style={{flex:1,backgroundColor:d?'#19191c':'white',justifyContent:'center',paddingBottom:d?36:0}}>
{[0,4].map(k=><View key={k} style={{flexDirection:'row',justifyContent:'space-evenly',marginVertical:15}}>{[0,1,2,3].map(j=>{const i=k+j;return <View key={i} style={{alignItems:'center',gap:10}}><BotAvatar motion="running" avatarSet="aora" size={76} identity={'sample'+i} color={['#FF781C','#1CC3B0','#A97EFE','#2A92FE'][j]} activity={states[(i+n)%8]}/><Text style={{color:d?'white':'#18181a',fontSize:14}}>{names[(i+n)%8]}</Text></View>})}</View>)}
</View>)}</View>}
registerRootComponent(Demo);
