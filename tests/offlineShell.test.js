import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { build } from 'vite'

test('built service worker provides offline app navigation without caching data requests', async () => {
  const result=await build({logLevel:'silent',build:{write:false}})
  const output=(Array.isArray(result)?result[0]:result).output
  const worker=output.find(item=>item.fileName==='sw.js').source
  const handlers=new Map(), cached=new Map(), base='https://app.example/Project-progress/'
  const cache={async addAll(urls){for(const url of urls)cached.set(url,{ok:true,body:`cached:${url}`})},async match(req){return cached.get(typeof req==='string'?req:req.url)}}
  vm.runInNewContext(worker,{URL,self:{registration:{scope:base},addEventListener:(name,fn)=>handlers.set(name,fn),skipWaiting:async()=>{},clients:{claim:async()=>{}}},caches:{open:async()=>cache,keys:async()=>[],delete:async()=>{}},fetch:async()=>{throw new Error('offline')}})
  let pending;handlers.get('install')({waitUntil:p=>{pending=p}});await pending
  assert.ok(cached.has(`${base}index.html`));assert.ok([...cached.keys()].some(url=>url.endsWith('.js')))
  assert.ok([...cached.keys()].every(url=>url.startsWith(base)))
  function request(url,mode='cors',method='GET'){let response;handlers.get('fetch')({request:{url,mode,method},respondWith:p=>{response=p}});return response}
  assert.equal((await request(`${base}?view=field`,'navigate')).body,`cached:${base}index.html`)
  assert.equal(request('https://api.example/rest/v1/tasks'),undefined)
  assert.equal(request(`${base}private-media.jpg`),undefined)
  assert.equal(request(base,'navigate','POST'),undefined)
  let answer
  function check(){handlers.get('message')({data:{type:'CHECK_OFFLINE_READY_V2'},ports:[{postMessage:value=>{answer=value}}],waitUntil:p=>{pending=p}});return pending}
  await check();assert.equal(answer.ready,true);assert.equal(answer.protocol,2)
  cached.delete(`${base}index.html`)
  await check();assert.equal(answer.ready,false)
})
