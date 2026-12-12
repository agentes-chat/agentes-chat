import {chatDirectory} from "../src/features/new/logic";
import {chatMatches as beforeRecipients} from "./baseline-new";
import {localResults,localSearchIndex} from "../src/features/search/logic";
import {settingsIndex,prepareSettings,findSettings} from "../src/features/settings/settings-search";
import {localResults as beforeLocal} from "./baseline-search";
import {findSettings as beforeSettings} from "./baseline-settings";
import {setLocale} from "../src/providers/i18n";
import {File,Paths} from "expo-file-system";
import {Platform} from "react-native";
import i18next from "i18next";

const make=(n:number)=>Array.from({length:n},(_,i)=>({userId:"user-"+i,name:["Teodoro","Íris","Nilo","Mar","Violeta","Gaia","Aurora","Otávio","Martim","Azul","Sofia","Luna"][(i*61)%12]+' '+((i*6211)%n),handle:'user'+i}));
const input=(n:number)=>({ actionLabels:{newConversation:"Nova conversa",newTask:"Nova tarefa",newAgent:"Criar agente"}, people:make(n), meId:"user-0",agents:make(Math.ceil(n/5)).map(m=>({...m,id:m.userId,role:'Operação e análise'})),channels:make(Math.ceil(n/4)).map(m=>({id:m.userId, name:'projeto-'+m.name,topic:'Operações'})),dms:make(Math.ceil(n/2)).map(m=>({channelId:m.userId,with:{type:'person',id:m.userId,name:m.name,handle:m.handle}}))});
const entries=settingsIndex({org:{id:'o',name:'Acme',role:'owner',permissions:['read','invite_people','view_audit','view_usage','manage_agents','configure','create_agents','manage_roles'],start:'home',showActivity:true,chatPrefs:{},agentStyle:'simple'},appIcon:true,about:true});
const letters=(s:string)=>[...s].map((_,i)=>s.slice(0,i+1));

const pause = (ms: number) => new Promise(r=>setTimeout(r,ms));
const records: any[]=[];
function report(row: any){
  records.push(row);
  const encoded=JSON.stringify(row);
  console.log("[audit] result "+encoded);
  if (Platform.OS==="ios") new File(Paths.cache,"measures.json").writeSync(JSON.stringify(records));
}
const sig=(r:any)=>[...r.actions,...r.people.map(x=>x.userId),...r.agents.map(x=>x.id),...r.channels.map(x=>x.id),...r.dms.map(x=>x.channelId)];
async function profile(name:string,words:string[],before:any,after:any){
  let checksum="";
  for(let i=-7;i<32;i++){
    for(const version of i%2===0?["before","after"]:["after","before"]){
      await pause(9);
      let calls=0;
      const translate=(k:string)=>{calls++;return i18next.t(k)};
      const at=performance.now();const query=(version==="before"?before:after)(translate);
      const run=performance.now();
      const values=[];const timings=[];
      for(const word of words){
        const key=performance.now();
        values.push(query(word));
        timings.push(performance.now()-key);
      }
      const end=performance.now();
      const keys=JSON.stringify(values.map(name==="settings"?(list:any)=>list.map((h:any)=>h.entry.id):name.startsWith("recipients-")?(r:any)=>[r.agents.map(x=>x.id),r.people.map(x=>x.userId)]:sig));
      if (!checksum) checksum=keys;
      if (keys!==checksum) throw new Error("Results diverged: "+name);
      if (i>=0)report({name,version,sample:i,build:run-at,ms:end-at,first:run-at+timings[0],times:timings,calls});
    }
  }
}
export async function measure(){
 try{
   report({event:"start",platform:Platform.OS,version:Platform.Version,hermes:!!globalThis.HermesInternal});
   setLocale("pt-BR");
   await pause(900);
   report({event:"locale",lang:i18next.language,count:entries.length});
   for(const n of [50,500,2500,5000]){
     const data=input(n);
     await profile("people-"+n,letters("Violeta"),()=>q=>beforeLocal(q,data),()=>{const index=localSearchIndex(data);return q=>localResults(q,index)});
     if(n===5000)await profile("no-match",letters("xyzq"),()=>q=>beforeLocal(q,data),()=>{const index=localSearchIndex(data);return q=>localResults(q,index)});
   }
   await profile("settings",letters("notificacoes"),t=>q=>beforeSettings(q,entries,t),t=>{const index=prepareSettings(entries,t);return q=>findSettings(q,index)});
   for(const n of [500,2500]){
     const data=input(n);
     await profile("recipients-"+n,["",...letters("Violeta")],()=>q=>beforeRecipients(q,data.agents,data.people,data.meId),()=>chatDirectory(data.agents,data.people,data.meId));
   }
   report({event:"done",ok:true});
 }catch(err){ report({event:"done",ok:false,error:String(err)}); }
}
