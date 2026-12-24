import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
const html=readFileSync(new URL("../public/index.html",import.meta.url),"utf8");
const source=html.slice(html.indexOf("async function consumeChatStream("),html.indexOf("const RESTART_ERROR_CODES="));
const event=data=>"data: "+JSON.stringify(data)+"\n\n";
const choice=(delta,finish_reason)=>({choices:[{delta,finish_reason}]});
function request(body,extra={}){
  return runInNewContext(source+";(async(body,onUpdate)=>consumeChatStream(await fetchChatResponse(body),body,onUpdate))",{setTimeout,clearTimeout,TextDecoder,getApiKey:()=>"test",abortController:new AbortController(),fetchChatResponse:async()=>new Response(body),...extra});
}
test("SSE flushes the final unterminated data line and accepts explicit stop without DONE",async()=>{
  const r=await request(event(choice({content:"one"}))+"data: "+JSON.stringify(choice({content:"two"},"stop")))({});
  assert.equal(r.msg.content,"onetwo");assert.equal(r.finish,"stop");
});
test("EOF without finish/DONE is an interruption, preserving live Thinking",async()=>{
  let live;
  await assert.rejects(request(event(choice({reasoning:"still working"})))({},m=>{live=m.reasoning}),e=>e.message.includes("終了通知なし")&&e.partialMessage.reasoning==="still working");
  assert.equal(live,"still working");
});
test("output limit is returned for automatic continuation; content filtering still fails explicitly",async()=>{
  const cut=await request(event(choice({content:"partial"},"length"))+"data: [DONE]\n\n")({});
  assert.equal(cut.finish,"length");assert.equal(cut.msg.content,"partial");
  await assert.rejects(request(event(choice({reasoning:"partial"},"content_filter"))+"data: [DONE]\n\n")({}),e=>e.partialMessage.reasoning==="partial"&&/停止/.test(e.message));
});
test("DONE-only termination remains compatible and the caller can recover an empty answer",async()=>{
  const result=await request(event(choice({reasoning:"thought"}))+"data: [DONE]\n\n")({});
  assert.equal(result.msg.reasoning,"thought");assert.equal(result.msg.content,"");
});
test("corrupt payloads and upstream error events fail explicitly",async()=>{
  await assert.rejects(request("data: {bad}\n\n")({}),/破損/);
  await assert.rejects(request(event({error:{code:"upstream_stream_interrupted",message:"stream interrupted"}}))({}),/stream interrupted/);
});
test("a stalled reader is cancelled and an idle timeout is surfaced",async()=>{
  let cancelled=false;
  const stream=new ReadableStream({pull(){return new Promise(()=>{})},cancel(){cancelled=true}});
  await assert.rejects(request(stream,{setTimeout:fn=>setTimeout(fn,5)})({}),/90秒/);
  assert.equal(cancelled,true);
});
test("proxy heartbeat comments do not reset the model's idle deadline",async()=>{
  let clock=0,reads=0,cancelled=false;const delays=[];
  const reader={read:async()=>{
    if(++reads<4){clock+=30000;return {value:new TextEncoder().encode(": keep-alive\n\n"),done:false}}
    return new Promise(()=>{});
  },cancel:async()=>{cancelled=true},releaseLock(){}};
  const run=request("",{Date:{now:()=>clock},fetchChatResponse:async()=>({body:{getReader:()=>reader}}),setTimeout:(fn,delay)=>{delays.push(delay);return setTimeout(fn,Math.min(delay,5))}});
  await assert.rejects(run({}),/90秒/);
  assert.deepEqual(delays,[90000,60000,30000]);assert.equal(cancelled,true);
});
test("ongoing Thinking can continue past the previous absolute deadline",async()=>{
  let clock=0,cancelled=false,reads=0;
  const reader={read:async()=>{clock+=60000;reads++;if(reads>9)return {done:true};return {value:new TextEncoder().encode(event(choice(reads<=8?{reasoning:"more thinking"}:{content:"done"},reads<=8?undefined:"stop"))),done:false}},cancel:async()=>{cancelled=true},releaseLock(){}};
  const run=request("",{Date:{now:()=>clock},fetchChatResponse:async()=>({body:{getReader:()=>reader}})});
  const result=await run({});assert.equal(result.msg.content,"done");assert.equal(result.msg.reasoning,"more thinking".repeat(8));assert.equal(cancelled,false);
});
test("rounds offer tools with auto choice; models without tools get no tool protocol",async()=>{
  const roundSource=html.slice(html.indexOf("const RESTART_ERROR_CODES="),html.indexOf("async function sendMessage("));
  const bodies=[];
  const make=supportsTools=>runInNewContext(roundSource+";streamRound",{
    getApiKey:()=>"test",selectedModel:()=>({provider:"groq",id:"test",supportsTools}),activeChat:()=>({id:"chat"}),
    settings:{temperature:0.4,maxTokens:16384,reasoning:true},buildTools:()=>[{function:{name:"web_search"}}],
    performStreamRequest:async body=>{bodies.push(body);return {msg:{content:"ok"}}},
  });
  const history=[{role:"user",content:"q"},{role:"assistant",content:"",tool_calls:[{id:"a",function:{name:"web_search",arguments:"{}"}}]},{role:"tool",tool_call_id:"a",content:"{}"}];
  await make(true)(history);await make(false)(history);
  assert.equal(bodies[0].tool_choice,"auto");assert.equal(bodies[0].tools.length,1);assert.equal(bodies[0].max_tokens,16384);assert.equal(bodies[0].reasoning.enabled,true);assert.equal(bodies[0].messages.length,3);
  assert.equal(bodies[1].tools,undefined);assert.equal(bodies[1].messages.length,2);assert.equal(bodies[1].messages[1].tool_calls,undefined);
});
test("server restarts are retryable by code, unlike user stops",()=>{
  const helpers=runInNewContext(html.slice(html.indexOf("const RESTART_ERROR_CODES="),html.indexOf("async function streamRound("))+";({restartableGenerationError})");
  assert.equal(helpers.restartableGenerationError({code:"server_restarting"}),true);
  assert.equal(helpers.restartableGenerationError({code:"delivery_lost"}),true);
  assert.equal(helpers.restartableGenerationError({code:"user_cancelled"}),false);
  assert.equal(helpers.restartableGenerationError(new Error("x")),false);
});

test("a route that rejects tools is retried once without them; other errors keep failing",async()=>{
  const roundSource=html.slice(html.indexOf("const RESTART_ERROR_CODES="),html.indexOf("async function sendMessage("));
  const run=message=>{const bodies=[],events=[];const fn=runInNewContext(roundSource+";streamRound",{
    getApiKey:()=>"test",selectedModel:()=>({provider:"crowllm",id:"m:free",supportsTools:true}),activeChat:()=>({id:"c"}),abortController:new AbortController(),
    settings:{temperature:0.4,maxTokens:1000},buildTools:()=>[{function:{name:"web_search"}}],
    performStreamRequest:async body=>{bodies.push(body);if(body.tools)throw Object.assign(new Error(message),{httpStatus:400});return {msg:{content:"ok"}}},
  });return {bodies,events,call:()=>fn([{role:"user",content:"q"}],null,e=>events.push(e))}};
  const rejected=run("This model does not support tool calling");
  assert.equal((await rejected.call()).msg.content,"ok");assert.equal(rejected.bodies.length,2);assert.equal(rejected.events[0].id,"tools-rejected");
  await rejected.call();assert.equal(rejected.bodies.length,3);
  const other=run("messages: invalid tool arguments");await assert.rejects(other.call());assert.equal(other.bodies.length,1);
});
