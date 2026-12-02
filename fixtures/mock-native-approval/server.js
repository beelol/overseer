#!/usr/bin/env node
// Loopback synthetic model responses for the installed native approval round trip.
// The server never executes the requested command or reads account credentials.
const http=require('http'),fs=require('fs');
const provider=process.env.APPROVAL_PROVIDER, action=process.env.APPROVAL_ACTION;
let calls=0;
const line=(event,data)=>`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const server=http.createServer((req,res)=>{
 let raw='';req.on('data',chunk=>raw+=chunk);req.on('end',()=>{
  if(req.method!=='POST'){res.writeHead(404);res.end();return;}
  const body=JSON.parse(raw);
  if(req.url.includes('count_tokens')){res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({input_tokens:1}));return;}
  calls++;
  fs.appendFileSync(process.env.APPROVAL_LOG,JSON.stringify({provider,path:req.url,request:calls})+'\n');
  let events=[];
  if(provider==='codex'){
   const response={id:`resp_approval_${calls}`};
   const item=calls===1?{type:'function_call',call_id:'call_approval',name:'exec_command',arguments:JSON.stringify({cmd:action,sandbox_permissions:'require_escalated',justification:'Run the private local approval fixture once.'})}:{type:'message',role:'assistant',id:'msg_approval',content:[{type:'output_text',text:'Local fixture complete.'}]};
   events=[['response.created',{type:'response.created',response}],['response.output_item.done',{type:'response.output_item.done',item}],['response.completed',{type:'response.completed',response:{...response,usage:{input_tokens:1,output_tokens:1,total_tokens:2}}}]];
  }else{
   const tool=calls===1;
   const block=tool?{type:'tool_use',id:'toolu_approval',name:'Bash',input:{}}:{type:'text',text:''};
   const delta=tool?{type:'input_json_delta',partial_json:JSON.stringify({command:action,description:'Run the private local approval fixture once.'})}:{type:'text_delta',text:'Local fixture complete.'};
   events=[['message_start',{type:'message_start',message:{id:'msg_approval',type:'message',role:'assistant',model:'haiku-local-fixture',content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:1,output_tokens:0}}}],['content_block_start',{type:'content_block_start',index:0,content_block:block}],['content_block_delta',{type:'content_block_delta',index:0,delta}],['content_block_stop',{type:'content_block_stop',index:0}],['message_delta',{type:'message_delta',delta:{stop_reason:tool?'tool_use':'end_turn',stop_sequence:null},usage:{output_tokens:1}}],['message_stop',{type:'message_stop'}]];
  }
  res.writeHead(200,{'content-type':'text/event-stream'});res.end(events.map(([event,data])=>line(event,data)).join(''));
 });
});
server.listen(0,'127.0.0.1',()=>fs.writeFileSync(process.env.APPROVAL_PORT,String(server.address().port)));
