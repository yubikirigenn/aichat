import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {Readable,PassThrough} from "node:stream";
import {once} from "node:events";
import {PROVIDERS,MODEL_CATALOG} from "../models.mjs";

const html=readFileSync(new URL("../public/index.html",import.meta.url),"utf8");
const harness=readFileSync(new URL("../public/harness.js",import.meta.url),"utf8");
const history=readFileSync(new URL("../public/history.js",import.meta.url),"utf8");
const ui=readFileSync(new URL("../public/chat-ui.js",import.meta.url),"utf8");
const server=readFileSync(new URL("../server.mjs",import.meta.url),"utf8");
const plain=value=>JSON.parse(JSON.stringify(value));
function promptHarness(settings={web:true,webResults:5,systemPrompt:"追加の固定指示"}){
  const fn=runInNewContext(history+html.slice(html.indexOf("function buildSystemPrompt("),html.indexOf("function isServerToolName("))+";({apiMessages,buildTools,buildSystemPrompt})",{
    settings,HARNESS_NOTICE_PREFIX:"[ハーネス自動通知・利用者の発言ではありません]\n",
    functionTools:[{type:"function",function:{name:"update_plan"}},{type:"function",function:{name:"workspace_read_file"}}],webFunctionTools:[{type:"function",function:{name:"web_search"}}],
    selectedModel:()=>({provider:"openrouter"}),clamp:(x,min,max)=>Math.min(max,Math.max(min,x)),safeImageDataUrl:()=>false,
  });
  return fn;
}
test("tool rounds and kept tool history preserve the static system/history prefix",()=>{
  const p=promptHarness(),chat={messages:[{role:"user",content:"調べて",at:"2026-11-27T12:40:00.000Z"}]};
  const first=plain(p.apiMessages(chat));
  assert.match(first[1].content,/^\[送信: 2026-11-27\(金\) 21:40 JST\]\n調べて$/);
  chat.messages.push({role:"assistant",content:"検索します",tool_calls:[{id:"t",type:"function",function:{name:"web_search",arguments:'{"query":"test"}'}}],internal:true},{role:"tool",tool_call_id:"t",name:"web_search",content:'{"ok":false}',internal:true});
  const original=JSON.stringify(chat),next=plain(p.apiMessages(chat));
  assert.deepEqual(next.slice(0,first.length),first);
  assert.equal(next.at(-1).role,"tool");assert.equal(next.length,first.length+2);
  assert.equal(JSON.stringify(chat),original);
});
test("earlier turns keep their tool calls/results; final answers are sent as written",()=>{
  const p=promptHarness();
  const chat={messages:[
    {role:"user",content:"直して",at:"2026-11-27T00:00:00.000Z"},
    {role:"assistant",content:"読みます",reasoning:"long private reasoning",reasoning_details:[{signature:"s"}],tool_calls:[{id:"r",type:"function",function:{name:"workspace_read_file",arguments:'{"path":"a.js"}'}}],hidden:true},
    {role:"tool",tool_call_id:"r",name:"workspace_read_file",content:'{"path":"a.js"}\n--- content ---\n1\tconst a=1;',hidden:true},
    {role:"user",content:"[ハーネス自動通知・利用者の発言ではありません]\n続き",harness:true,hidden:true,at:"2026-11-27T00:00:00.000Z"},
    {role:"assistant",content:"修正しました",toolContextKept:true,toolEvents:[{name:"workspace_read_file",detail:{arguments:{path:"a.js"},result:{ok:true}}}],timeline:[{kind:"text",text:"読みます"},{kind:"text",text:"修正しました"}]},
  ]};
  const messages=plain(p.apiMessages(chat));
  assert.equal(messages[2].tool_calls[0].id,"r");assert.equal(messages[2].reasoning,undefined);assert.equal(messages[2].reasoning_details[0].signature,"s");
  assert.match(messages[3].content,/1\tconst a=1;/);
  assert.doesNotMatch(messages[4].content,/送信:/);
  assert.equal(messages[5].content,"修正しました");
});
test("one web tool system for every provider; planner Off removes the plan tool",()=>{
  const names=settings=>plain(promptHarness(settings).buildTools()).map(t=>t.function.name);
  assert.deepEqual(names({web:true,planner:"auto"}),["update_plan","workspace_read_file","web_search"]);
  assert.deepEqual(names({web:false,planner:"off"}),["workspace_read_file"]);
  const tools=plain(promptHarness().buildTools());assert.ok(!tools.some(t=>t.type.startsWith("openrouter:")));
  assert.match(promptHarness().buildSystemPrompt(),/ハーネス自動通知/);
  assert.doesNotMatch(promptHarness({web:true,planner:"off"}).buildSystemPrompt(),/update_plan で計画/);
});
test("OpenRouter gets a validated conversation session; other providers get no unsupported hint",()=>{
  const adapt=runInNewContext(server.slice(server.indexOf("function adaptProviderBody("),server.indexOf("async function providerFetch("))+";adaptProviderBody");
  for(const provider of Object.values(PROVIDERS)){
    const model=MODEL_CATALOG.find(m=>m.provider===provider.id);
    const body={model:model.id,messages:[],cache_session_id:"chat-123",session_id:"injected"};
    const result=adapt(provider,body,model);
    assert.equal(result.cache_session_id,undefined);assert.equal(result.session_id,provider.id==="openrouter"?"chat-123":undefined);
    assert.equal(body.session_id,"injected");
  }
  for(const id of [null,"","x".repeat(129),"line\nbreak"]){
    assert.equal(adapt(PROVIDERS.openrouter,{cache_session_id:id}).session_id,undefined);
  }
});
test("cache usage distinguishes an actual zero hit from missing or partial metrics",()=>{
  const {readCacheUsage}=runInNewContext(harness+";({readCacheUsage})",{});
  const label=runInNewContext(ui+";cacheUsageLabel",{});
  assert.equal(readCacheUsage({prompt_tokens:2000}),null);
  assert.equal(readCacheUsage({prompt_tokens:100,cached_tokens:80}),null);
  assert.equal(readCacheUsage({prompt_tokens:100,prompt_tokens_details:{cached_tokens:101}}),null);
  assert.equal(readCacheUsage({prompt_tokens:100,prompt_tokens_details:{cached_tokens:-1}}),null);
  assert.deepEqual(plain(readCacheUsage({prompt_tokens:2000,prompt_tokens_details:{cached_tokens:1500,cache_write_tokens:100}})),{prompt_tokens:2000,cached_tokens:1500,cache_write_tokens:100});
  assert.equal(readCacheUsage({prompt_tokens:100,prompt_cache_hit_tokens:0}).cached_tokens,0);
  assert.match(label({reported_rounds:0}),/未報告/);
  assert.match(label({prompt_tokens:2000,cached_tokens:1500,reported_rounds:1,total_rounds:2}),/75.0%.*1\/2 rounds/);
});
test("non-streaming title response stays valid JSON instead of receiving an SSE prefix",async()=>{
  let handler,headers={},sent,writes=0;
  runInNewContext(server.slice(server.indexOf('async function handleChat('),server.indexOf("function providerCheckEndpoint(")),{
    createDetachedChat:({handleChat})=>handleChat,
    app:{post:(_path,fn)=>handler=fn},authorizeRequest:()=>({ok:true}),requestedModel:()=>({provider:"groq",id:"test"}),
    providerAccess:()=>({ok:true,provider:{label:"Groq"},apiKey:"mock"}),removeAccessPassword:body=>body,adaptProviderBody:(_provider,body)=>body,
    providerFetch:async()=>Response.json({choices:[{message:{content:"自動タイトル"}}]}),
  });
  const res={status(){return this},setHeader(key,value){headers[key]=value},send(text){sent=text;return this},write(){writes++}};
  await handler({body:{provider:"groq",model:"test",stream:false,messages:[]}},res);
  assert.equal(JSON.parse(sent).choices[0].message.content,"自動タイトル");assert.equal(writes,0);assert.match(headers["Content-Type"],/application\/json/);
});
test("proxy emits a safe SSE error when the upstream stream breaks after headers",async()=>{
  let handler;
  const upstream=new ReadableStream({start(controller){
    controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"reasoning":"partial"}}]}\n\n'));
    setTimeout(()=>controller.error(new Error("private upstream trace")),5);
  }});
  runInNewContext(server.slice(server.indexOf('async function handleChat('),server.indexOf("function providerCheckEndpoint(")),{
    createDetachedChat:({handleChat})=>handleChat,
    app:{post:(_path,fn)=>handler=fn},authorizeRequest:()=>({ok:true}),requestedModel:()=>({provider:"groq",id:"test"}),
    providerAccess:()=>({ok:true,provider:{label:"Groq"},apiKey:"mock"}),removeAccessPassword:body=>body,adaptProviderBody:(_provider,body)=>body,
    providerFetch:async()=>new Response(upstream,{headers:{"Content-Type":"text/event-stream"}}),
    Readable,setInterval,clearInterval,console:{error(){}},
  });
  const res=new PassThrough();let output="";res.on("data",chunk=>{output+=chunk});
  res.status=()=>res;res.setHeader=()=>{};res.flushHeaders=()=>{res.headersSent=true};
  const finished=once(res,"finish");
  await handler({body:{provider:"groq",model:"test",stream:true,messages:[]}},res);await finished;
  assert.match(output,/partial/);assert.match(output,/upstream_stream_interrupted/);assert.doesNotMatch(output,/private upstream trace/);
});
