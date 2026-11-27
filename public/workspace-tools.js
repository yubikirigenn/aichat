/* Playground tool helpers: line-numbered reads, search, sandboxed JS and preview bridge. */
const READ_MAX_LINES=2000,READ_MAX_CHARS=60000,READ_MAX_LINE_CHARS=20000;
function numberedFileSlice(content,{start_line,end_line}={},{maxLines=READ_MAX_LINES,maxChars=READ_MAX_CHARS}={}) {
  const lines=String(content).split("\n"),total=lines.length,start=start_line??1;
  if(!Number.isInteger(start)||start<1||start>total)throw new Error(`start_lineは1〜${total}の整数で指定してください（このファイルは${total}行です）。`);
  const requestedEnd=end_line??start+maxLines-1;
  if(!Number.isInteger(requestedEnd)||requestedEnd<start)throw new Error("end_lineはstart_line以上の整数で指定してください。");
  const last=Math.min(total,requestedEnd,start+maxLines-1),width=String(last).length,rows=[];
  let chars=0,end=start-1,clipped=false;
  for(let n=start;n<=last;n++){
    let line=lines[n-1];
    if(line.length>READ_MAX_LINE_CHARS){line=line.slice(0,READ_MAX_LINE_CHARS)+" …[この行は長すぎるため以降を省略]";clipped=true}
    const row=String(n).padStart(width," ")+"\t"+line;
    if(rows.length&&chars+row.length+1>maxChars)break;
    rows.push(row);chars+=row.length+1;end=n;
  }
  return {total_lines:total,start_line:start,end_line:end,has_more:end<total,next_start_line:end<total?end+1:null,...(clipped?{long_line_clipped:true}:{}),content:rows.join("\n")};
}
function escapeRegExp(text){return String(text).replace(/[.*+?^${}()|[\]\\]/g,"\\$&")}
function searchWorkspaceLines(files,{query,regex=false,case_sensitive=false,context_lines=0,max_results=30}={},{maxChars=40000}={}) {
  if(typeof query!=="string"||!query)throw new Error("queryを指定してください。");
  if(!Number.isInteger(context_lines)||context_lines<0||context_lines>5)throw new Error("context_linesは0〜5の整数で指定してください。");
  if(!Number.isInteger(max_results)||max_results<1||max_results>100)throw new Error("max_resultsは1〜100の整数で指定してください。");
  let pattern;
  try{pattern=new RegExp(regex?query:escapeRegExp(query),case_sensitive?"":"i")}catch(error){throw new Error("正規表現が不正です: "+error.message)}
  const matches=[],clip=text=>String(text).slice(0,300);let chars=0,truncated=false,searched=0;
  scan:for(const file of files){
    searched++;const lines=String(file.content).split("\n");
    for(let i=0;i<lines.length;i++){
      if(!pattern.test(lines[i]))continue;
      const match={path:file.path,line:i+1,text:clip(lines[i])};
      if(context_lines){
        match.before=lines.slice(Math.max(0,i-context_lines),i).map((text,k)=>({line:Math.max(0,i-context_lines)+k+1,text:clip(text)}));
        match.after=lines.slice(i+1,i+1+context_lines).map((text,k)=>({line:i+k+2,text:clip(text)}));
      }
      const size=JSON.stringify(match).length;
      if(matches.length>=max_results||chars+size>maxChars){truncated=true;break scan}
      matches.push(match);chars+=size;
    }
  }
  return {query,regex,case_sensitive,matches,count:matches.length,truncated,files_searched:searched};
}

// Relative imports cannot resolve against data: module URLs, so workspace
// modules are addressed as bare "@ws/<path>" specifiers through an import map.
function resolveWorkspacePath(base,rel){
  const stack=String(base).split("/");stack.pop();
  for(const part of String(rel).split(/[?#]/)[0].split("/")){
    if(!part||part===".")continue;
    if(part===".."){if(!stack.length)return null;stack.pop()}else stack.push(part);
  }
  return stack.join("/")||null;
}
function rewriteModuleImports(code,fromPath,exists){
  return String(code).replace(/(\bfrom\s*|\bimport\s*\(?\s*)(["'])((?:\.{1,2}\/|\/)[^"'\n]*)\2/g,(all,lead,quote,spec)=>{
    const target=spec.startsWith("/")?spec.slice(1).split(/[?#]/)[0]:resolveWorkspacePath(fromPath,spec);
    return target&&exists(target)?`${lead}${quote}@ws/${target}${quote}`:all;
  });
}

// Runs inside the sandboxed preview document (opaque origin).
function previewReporter(runId){
  const text=value=>{try{if(value instanceof Error)return value.stack||String(value);if(value&&typeof value==="object")return value.nodeType===1?value.outerHTML.slice(0,500):JSON.stringify(value);return String(value)}catch{return String(value)}};
  const send=(kind,message,extra={})=>parent.postMessage({channel:"workspace-preview",runId,kind,message:String(message).slice(0,2000),...extra},"*");
  for(const level of ["log","info","warn","error","debug"]){
    const original=console[level];
    console[level]=(...args)=>{try{send("console",level+": "+args.map(text).join(" "))}catch{}return original.apply(console,args)};
  }
  addEventListener("error",event=>{
    if(event instanceof ErrorEvent){
      // The stack names workspace files via sourceURL; the event position is relative to the whole page.
      const stack=event.error?.stack?"\n"+String(event.error.stack).split("\n").slice(0,6).join("\n"):"";
      const where=!stack&&event.filename?` (${String(event.filename).slice(0,160)}:${event.lineno}:${event.colno})`:"";
      send("error",(event.message||"Error")+where+stack);
    }else send("error","Resource load failed: "+(event.target?.src||event.target?.href||"unknown"));
  },true);
  addEventListener("unhandledrejection",event=>send("rejection",text(event.reason)));
  addEventListener("DOMContentLoaded",()=>send("ready","DOM loaded"));
  addEventListener("load",()=>send("load","window load"));
  addEventListener("click",event=>send("click",event.target.tagName+"#"+(event.target.id||"")+(event.isTrusted?"":" (scripted)")),true);
  const describeElement=element=>({tag:element.tagName.toLowerCase(),id:element.id||undefined,class:typeof element.className==="string"&&element.className?element.className.slice(0,120):undefined,
    text:String(element.innerText??element.textContent??"").trim().slice(0,300),value:"value" in element?String(element.value).slice(0,300):undefined,
    visible:!!(element.offsetWidth||element.offsetHeight||element.getClientRects().length),disabled:element.disabled===true||undefined});
  const describe=value=>{
    if(value===undefined)return "undefined";
    if(value instanceof Element)return describeElement(value);
    if(value instanceof NodeList||value instanceof HTMLCollection)return [...value].slice(0,20).map(describeElement);
    try{const json=JSON.stringify(value);return json===undefined?String(value):JSON.parse(json)}catch{return String(value)}
  };
  const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
  const run=async command=>{
    if(command.action==="eval"){let fn;try{fn=new AsyncFunction("return ("+command.code+"\n)")}catch{fn=new AsyncFunction(command.code)}return describe(await fn())}
    const nodes=[...document.querySelectorAll(command.selector)];
    if(command.action==="click"){
      const element=nodes[0];if(!element)throw new Error("selectorに一致する要素がありません: "+command.selector);
      element.scrollIntoView?.({block:"center"});element.click();return {clicked:describeElement(element),matches:nodes.length};
    }
    if(command.action==="query")return {count:nodes.length,elements:nodes.slice(0,10).map(describeElement),first_html:nodes[0]?nodes[0].outerHTML.slice(0,3000):null};
    throw new Error("不明なPreview操作です: "+command.action);
  };
  addEventListener("message",async event=>{
    const command=event.data;
    if(event.source!==parent||command?.channel!=="workspace-preview-command"||command.runId!==runId)return;
    let reply;try{reply={ok:true,value:await run(command)}}catch(error){reply={ok:false,error:text(error)}}
    try{send("command-result","",{id:command.id,...reply})}catch(error){send("command-result","",{id:command.id,ok:false,error:"結果を送信できませんでした: "+text(error)})}
  });
}
function previewReporterSource(runId){return `(${previewReporter.toString()})(${JSON.stringify(runId)});`}

// Runs in a data: URL worker: opaque origin (no app storage) and killable.
function runJsWorkerMain(){
  self.onmessage=async event=>{
    const {code,files}=event.data,logs=[];let size=0;
    const text=value=>{try{if(value instanceof Error)return value.stack||String(value);return value&&typeof value==="object"?JSON.stringify(value):String(value)}catch{return String(value)}};
    for(const level of ["log","info","warn","error","debug"])console[level]=(...args)=>{const line=level+": "+args.map(text).join(" ");size+=line.length;if(size<=20000)logs.push(line.slice(0,4000))};
    const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
    try{
      let fn;try{fn=new AsyncFunction("files","return ("+code+"\n)")}catch{fn=new AsyncFunction("files",code)}
      const value=await fn(files);let out;
      try{out=value===undefined?"undefined":JSON.parse(JSON.stringify(value))}catch{out=String(value)}
      self.postMessage({ok:true,value:out,logs,logs_truncated:size>20000});
    }catch(error){self.postMessage({ok:false,code:"run_js_error",error:String(error?.stack||error).slice(0,4000),logs,logs_truncated:size>20000})}
  };
}
function runJsInWorker(code,{files={},timeoutMs=10000,signal,WorkerImpl=Worker}={}){
  return new Promise(resolve=>{
    const started=Date.now();let worker;
    try{worker=new WorkerImpl("data:text/javascript;charset=utf-8,"+encodeURIComponent(`(${runJsWorkerMain.toString()})()`))}
    catch(error){resolve({ok:false,code:"run_js_unavailable",error:"このブラウザではJS実行環境を起動できません: "+String(error?.message||error)});return}
    const finish=value=>{clearTimeout(timer);signal?.removeEventListener("abort",abort);worker.terminate();resolve({...value,elapsed_ms:Date.now()-started})};
    const abort=()=>finish({ok:false,code:"run_js_aborted",error:"停止操作により中断しました。"});
    const timer=setTimeout(()=>finish({ok:false,code:"run_js_timeout",error:`${timeoutMs}ms以内に終わらなかったため停止しました。`}),timeoutMs);
    signal?.addEventListener("abort",abort,{once:true});
    worker.onmessage=event=>finish(event.data);
    worker.onerror=event=>{event.preventDefault?.();finish({ok:false,code:"run_js_error",error:String(event.message||"Worker error")})};
    worker.postMessage({code,files});
  });
}
function boundedJSONValue(value,limit=20000){
  let json;try{json=JSON.stringify(value)}catch{json=String(value)}
  if(json===undefined)return {value:"undefined"};
  return json.length<=limit?{value}:{value:json.slice(0,limit),value_truncated:true,value_chars:json.length};
}
