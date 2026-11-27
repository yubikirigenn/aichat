import test from "node:test";
import assert from "node:assert/strict";
import { readWebPage, webPageByteLimit, decodeWebBody, webContentKind, extractPdfText, isPrivateOrLocalUrl, isBlockedAddress, guardedLookup } from "../web-reader.mjs";
import http from "node:http";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

test("web reader retries transient HTTP/network failures once and records recovery",async()=>{
  for(const first of [()=>new Response("busy",{status:503}),()=>{throw Object.assign(new Error("fetch failed"),{cause:{code:"ECONNRESET"}})}]){
    let calls=0;
    const result=await readWebPage("https://example.com",{fetchImpl:async()=>++calls===1?first():new Response("success"),retryDelay:async()=>{}});
    assert.equal(calls,2);assert.equal(result.attempts,2);assert.equal(result.raw,"success");
  }
});
test("permanent HTTP failures are not retried and retain status/action",async()=>{
  let calls=0;
  await assert.rejects(readWebPage("https://example.com",{fetchImpl:async()=>{calls++;return new Response("denied",{status:403})}}),error=>error.upstream_status===403&&error.retryable===false&&error.attempts===1&&Boolean(error.next_action));
  assert.equal(calls,1);
});
test("rate limits are retryable later but not retried immediately",async()=>{
  let calls=0;
  await assert.rejects(readWebPage("https://example.com",{fetchImpl:async()=>{calls++;return new Response("limited",{status:429})}}),error=>error.upstream_status===429&&error.retryable===true&&error.attempts===1);
  assert.equal(calls,1);
});
test("exhausted retries retain DNS/network codes and attempt count",async()=>{
  await assert.rejects(readWebPage("https://example.com",{fetchImpl:async()=>{throw Object.assign(new Error("fetch failed"),{cause:{code:"EAI_AGAIN"}})},retryDelay:async()=>{}}),error=>error.network_code==="EAI_AGAIN"&&error.attempts===2&&error.retryable===true);
});
test("redirect destinations are checked before a new request and the final URL is returned",async()=>{
  const checked=[],fetched=[];
  const result=await readWebPage("https://example.com/a",{validateUrl:url=>checked.push(url),fetchImpl:async url=>{fetched.push(url);return fetched.length===1?new Response(null,{status:302,headers:{location:"/b"}}):new Response("page");}});
  assert.deepEqual(checked,fetched);assert.equal(result.final_url,"https://example.com/b");
  let calls=0;
  await assert.rejects(readWebPage("https://example.com",{validateUrl:url=>{if(url.includes("127.0.0.1"))throw new Error("blocked")},fetchImpl:async()=>{calls++;return new Response(null,{status:302,headers:{location:"http://127.0.0.1/"}})}}),/blocked/);
  assert.equal(calls,1);
});
test("oversized bodies are cancelled rather than parsed",async()=>{
  await assert.rejects(readWebPage("https://example.com",{maxBytes:2000000,fetchImpl:async()=>new Response("x".repeat(2000001))}),error=>error.code==="web_fetch_too_large"&&error.attempts===1);
});
test("page size defaults to 20 MB and accepts a validated administrator override",async()=>{
  assert.equal(webPageByteLimit(""),20000000); assert.equal(webPageByteLimit("30000000"),30000000);
  for(const value of ["bad","0","-1","1.5","Infinity","100000001"])assert.throws(()=>webPageByteLimit(value));
  const result=await readWebPage("https://example.com",{maxBytes:webPageByteLimit(""),fetchImpl:async()=>new Response("x".repeat(2000001))});
  assert.equal(result.raw.length,2000001);assert.equal(result.bytes,2000001);
});
test("byte limit is inclusive and counts UTF-8 bytes, not characters",async()=>{
  const result=await readWebPage("https://example.com",{maxBytes:6,fetchImpl:async()=>new Response("あい")});
  assert.equal(result.bytes,6);
  await assert.rejects(readWebPage("https://example.com",{maxBytes:5,fetchImpl:async()=>new Response("あい")}),e=>e.code==="web_fetch_too_large");
  await assert.rejects(readWebPage("https://example.com",{maxBytes:5,fetchImpl:async()=>new Response("x",{headers:{"content-length":"6"}})}),e=>e.code==="web_fetch_too_large"&&e.attempts===1);
});
test("web-fetch route keeps the document beyond 50000 characters while bounding the excerpt",async()=>{
  const source=readFileSync(new URL("../server.mjs",import.meta.url),"utf8");
  const extractReadableText=runInNewContext(source.slice(source.indexOf("function extractReadableText("),source.indexOf('app.post("/api/web-search"'))+";extractReadableText",{
    stripHtml:value=>value.replace(/<[^>]+>/g,""),decodeHtmlEntities:value=>value,
  });
  let handler;
  const raw="<html><title>Large page</title><article>"+"x".repeat(2000001)+"TAIL_NEEDLE</article><script>HIDDEN_SCRIPT</script></html>";
  runInNewContext(source.slice(source.indexOf('app.post("/api/web-fetch"'),source.indexOf("app.use(express.static")),{
    app:{post:(_path,fn)=>{handler=fn}},authorizeRequest:()=>({ok:true}),
    isPrivateOrLocalUrl:()=>false,parseXPostUrl:()=>{throw new Error("not X")},SEARCH_UA:"test",extractReadableText,webContentKind,decodeWebBody,Buffer,
    readWebPage:async()=>({raw,bytes:raw.length,contentType:"text/html",status:200,final_url:"https://example.com",attempts:1}),
  });
  let result;const res={json:value=>{result=value},status:()=>res};
  await handler({body:{url:"https://example.com",max_chars:500,include_full_content:true}},res);
  assert.equal(result.content.length,500);assert.ok(result.full_content.length>2000000);
  assert.match(result.full_content,/TAIL_NEEDLE/);assert.doesNotMatch(result.full_content,/HIDDEN_SCRIPT/);
  assert.equal(result.full_content_truncated,false);assert.equal(result.truncated,true);
  assert.equal(result.stored_chars,result.full_content.length);
  await handler({body:{url:"https://example.com",max_chars:500}},res);
  assert.equal(result.full_content,undefined);assert.equal(result.content.length,500);assert.ok(result.total_chars>2000000);
});

function routeHarness(response,extra={}){
  const source=readFileSync(new URL("../server.mjs",import.meta.url),"utf8");
  const helpers=runInNewContext(source.slice(source.indexOf("function extractReadableText("),source.indexOf('app.post("/api/web-search"'))+";({extractReadableText})",{
    URL,stripHtml:value=>value.replace(/<[^>]+>/g,""),decodeHtmlEntities:value=>value.replace(/&amp;/g,"&"),
  });
  let handler;
  runInNewContext(source.slice(source.indexOf('app.post("/api/web-fetch"'),source.indexOf("app.use(express.static")),{
    app:{post:(_path,fn)=>{handler=fn}},authorizeRequest:()=>({ok:true}),isPrivateOrLocalUrl:()=>false,parseXPostUrl:()=>{throw new Error("not X")},SEARCH_UA:"test",
    ...helpers,webContentKind,decodeWebBody,extractPdfText,Buffer,redactSecrets:value=>value,readWebPage:async()=>response,...extra,
  });
  return async body=>{let status=200,result;const res={json:value=>{result=value;return res},status:code=>{status=code;return res}};await handler({body},res);return {status,result}};
}
test("HTML becomes structured text with absolute links; page chrome is dropped",async()=>{
  const html='<html><title>Doc</title><nav>MENU_ITEMS</nav><main><h2>Install</h2><p>See <a href="/docs/start?a=1&amp;b=2">the guide</a> and <a href="javascript:alert(1)">bad</a>.</p><ul><li>one</li><li>two</li></ul>'+"<p>"+"body text ".repeat(80)+"</p></main><footer>FOOTER</footer></html>";
  const body=Buffer.from(html);
  const fetch=routeHarness({raw:html,body,bytes:body.length,contentType:"text/html",status:200,final_url:"https://example.com/page",attempts:1});
  const {result}=await fetch({url:"https://example.com/page",max_chars:5000});
  assert.match(result.content,/## Install/);assert.match(result.content,/\[the guide\]\(https:\/\/example\.com\/docs\/start\?a=1&b=2\)/);
  assert.match(result.content,/- one\n?/);assert.doesNotMatch(result.content,/MENU_ITEMS|FOOTER|javascript:/);assert.match(result.content,/bad/);
});
test("Shift_JIS pages are decoded by their declared charset",async()=>{
  const body=Buffer.concat([Buffer.from('<html><head><meta charset="Shift_JIS"><title>t</title></head><body><p>'),Buffer.from([0x93,0xfa,0x96,0x7b,0x8c,0xea]),Buffer.from("</p></body></html>")]);
  assert.equal(decodeWebBody(Buffer.from([0x93,0xfa,0x96,0x7b,0x8c,0xea]),"text/plain; charset=shift_jis"),"日本語");
  const fetch=routeHarness({raw:body.toString("utf8"),body,bytes:body.length,contentType:"text/html",status:200,final_url:"https://example.jp/",attempts:1});
  const {result}=await fetch({url:"https://example.jp/"});assert.match(result.content,/日本語/);
});
test("PDF text is extracted per page and binaries are refused explicitly",async()=>{
  const pdf=Buffer.from(`%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 144]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 44>>stream
BT /F1 18 Tf 20 100 Td (Hello PDF world) Tj ET
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
%%EOF`,"latin1");
  assert.equal(webContentKind("application/octet-stream",pdf),"pdf");
  const fetchPdf=routeHarness({raw:"",body:pdf,bytes:pdf.length,contentType:"application/pdf",status:200,final_url:"https://example.com/a.pdf",attempts:1});
  const {result}=await fetchPdf({url:"https://example.com/a.pdf",include_full_content:true});
  assert.equal(result.content_kind,"pdf");assert.equal(result.pages,1);assert.match(result.content,/\[p\.1\]\nHello PDF world/);
  const image=Buffer.from([0x89,0x50,0x4e,0x47,0,0,0]);
  const fetchImage=routeHarness({raw:"",body:image,bytes:image.length,contentType:"image/png",status:200,final_url:"https://example.com/a.png",attempts:1});
  const refused=await fetchImage({url:"https://example.com/a.png"});
  assert.equal(refused.status,415);assert.equal(refused.result.error.code,"unsupported_content_type");
});

test("internal addresses are blocked in every literal form, public ones are allowed",()=>{
  for(const url of ["http://localhost/","http://foo.localhost/","http://printer.local/","http://[::1]/","http://[::ffff:127.0.0.1]/","http://169.254.169.254/latest/meta-data","http://100.64.0.1/","http://0x7f000001/","http://2130706433/","http://10.1.2.3/","http://172.16.0.1/","http://192.168.1.1/","http://[fd00::1]/","http://[fe80::1]/","http://[64:ff9b::7f00:1]/","http://0.0.0.0/","file:///etc/passwd","not a url"])
    assert.equal(isPrivateOrLocalUrl(url),true,url);
  for(const url of ["https://example.com/","https://8.8.8.8/","http://[2606:4700:4700::1111]/","https://172.32.0.1/"])
    assert.equal(isPrivateOrLocalUrl(url),false,url);
  assert.equal(isBlockedAddress("::ffff:10.0.0.1"),true);assert.equal(isBlockedAddress("1.1.1.1"),false);assert.equal(isBlockedAddress("garbage"),true);
});
test("names that resolve to internal addresses are refused at connect time",async()=>{
  const blocked=await new Promise(resolve=>guardedLookup("localhost",{},error=>resolve(error)));
  assert.equal(blocked.code,"blocked_url");
  const server=http.createServer((_req,res)=>res.end("INTERNAL")).listen(0,"127.0.0.1");await once(server,"listening");
  try{
    // The default fetch is guarded even when the caller adds no URL check (e.g. a redirect target).
    await assert.rejects(readWebPage(`http://localhost:${server.address().port}/`,{retryDelay:async()=>{}}),error=>error.code==="blocked_url"&&error.retryable===false&&error.attempts===1);
  }finally{server.close()}
});
