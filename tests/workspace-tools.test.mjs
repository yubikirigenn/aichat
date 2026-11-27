import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source=readFileSync(new URL("../public/workspace-tools.js",import.meta.url),"utf8");
const t=runInNewContext(source+";({numberedFileSlice,searchWorkspaceLines,rewriteModuleImports,resolveWorkspacePath,previewReporterSource,runJsInWorker,boundedJSONValue})",{setTimeout,clearTimeout});
const plain=value=>JSON.parse(JSON.stringify(value));

test("file reads are line-numbered ranges with an explicit continuation",()=>{
  const content=Array.from({length:2500},(_,i)=>`line ${i+1}`).join("\n");
  const first=t.numberedFileSlice(content);
  assert.equal(first.total_lines,2500);assert.equal(first.start_line,1);assert.equal(first.end_line,2000);assert.equal(first.has_more,true);assert.equal(first.next_start_line,2001);
  assert.match(first.content,/^   1\tline 1\n   2\tline 2/);
  const rest=t.numberedFileSlice(content,{start_line:2001});
  assert.equal(rest.end_line,2500);assert.equal(rest.has_more,false);assert.equal(rest.next_start_line,null);assert.match(rest.content,/^2001\tline 2001/);
  const range=t.numberedFileSlice(content,{start_line:10,end_line:12});
  assert.equal(range.content,"10\tline 10\n11\tline 11\n12\tline 12");
  assert.throws(()=>t.numberedFileSlice(content,{start_line:2501}),/1〜2500/);
  assert.throws(()=>t.numberedFileSlice(content,{start_line:5,end_line:4}));
});
test("reads stop at the character budget and clip only overlong lines",()=>{
  const wide=Array.from({length:100},()=>"x".repeat(1000)).join("\n");
  const slice=t.numberedFileSlice(wide,{},{maxChars:10000});
  assert.ok(slice.end_line<100);assert.equal(slice.has_more,true);assert.ok(slice.content.length<=10000);
  const minified=t.numberedFileSlice("y".repeat(50000));
  assert.equal(minified.long_line_clipped,true);assert.ok(minified.content.length<21000);
});
test("search supports literal, regex, case and context lines",()=>{
  const files=[{path:"a.js",content:"const Alpha=1;\nfunction go(){\n  return alpha+1;\n}\n"},{path:"b.css",content:".alpha{color:red}"}];
  const literal=t.searchWorkspaceLines(files,{query:"alpha"});
  assert.equal(literal.count,3);assert.deepEqual(plain(literal.matches.map(m=>[m.path,m.line])),[["a.js",1],["a.js",3],["b.css",1]]);
  assert.equal(t.searchWorkspaceLines(files,{query:"alpha",case_sensitive:true}).count,2);
  assert.equal(t.searchWorkspaceLines(files,{query:"a.p"}).count,0);
  const regex=t.searchWorkspaceLines(files,{query:"function \\w+\\(",regex:true,context_lines:1});
  assert.equal(regex.count,1);assert.equal(regex.matches[0].before[0].line,1);assert.equal(regex.matches[0].after[0].text,"  return alpha+1;");
  assert.throws(()=>t.searchWorkspaceLines(files,{query:"(",regex:true}),/正規表現/);
  assert.equal(t.searchWorkspaceLines(files,{query:"a",max_results:2}).truncated,true);
});
test("relative module imports become import-map specifiers only for existing workspace files",()=>{
  const exists=path=>["src/util.js","src/lib/math.js","main.js"].includes(path);
  const code='import {a} from "./util.js";\nimport m from \'./lib/math.js\';\nexport * from "../main.js";\nimport "./missing.js";\nconst lazy=import("./util.js");\nimport x from "https://cdn.example/x.js";';
  const rewritten=t.rewriteModuleImports(code,"src/app.js",exists);
  assert.match(rewritten,/from "@ws\/src\/util\.js"/);assert.match(rewritten,/from '@ws\/src\/lib\/math\.js'/);assert.match(rewritten,/from "@ws\/main\.js"/);
  assert.match(rewritten,/import "\.\/missing\.js"/);assert.match(rewritten,/import\("@ws\/src\/util\.js"\)/);assert.match(rewritten,/https:\/\/cdn\.example\/x\.js/);
  assert.equal(t.resolveWorkspacePath("a/b.js","../../x.js"),null);
});
test("preview reporter source is a self-contained script bound to one run",()=>{
  const script=t.previewReporterSource("run-1");
  assert.doesNotMatch(script,/<\/script/i);assert.match(script,/"run-1"/);
  assert.doesNotThrow(()=>new Function(script));
});
test("run_js returns values and logs, and times out by terminating the worker",async()=>{
  class FakeWorker{
    constructor(url){this.url=url;FakeWorker.last=this}
    postMessage(data){if(data.code==="hang")return;setTimeout(()=>this.onmessage({data:{ok:true,value:data.files["a.csv"].length,logs:["log: hi"]}}),1)}
    terminate(){this.terminated=true}
  }
  const ok=await t.runJsInWorker("files['a.csv'].length",{files:{"a.csv":"1,2"},WorkerImpl:FakeWorker});
  assert.equal(ok.ok,true);assert.equal(ok.value,3);assert.equal(FakeWorker.last.terminated,true);assert.match(FakeWorker.last.url,/^data:text\/javascript/);
  const hung=await t.runJsInWorker("hang",{timeoutMs:20,WorkerImpl:FakeWorker});
  assert.equal(hung.ok,false);assert.equal(hung.code,"run_js_timeout");assert.equal(FakeWorker.last.terminated,true);
  const controller=new AbortController();const pending=t.runJsInWorker("hang",{timeoutMs:5000,signal:controller.signal,WorkerImpl:FakeWorker});controller.abort();
  assert.equal((await pending).code,"run_js_aborted");
  assert.deepEqual(plain(t.boundedJSONValue({a:1})),{value:{a:1}});assert.equal(t.boundedJSONValue("x".repeat(30000)).value_truncated,true);
});
