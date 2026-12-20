/** Static bootstrap, run by a fresh Node process with an empty environment.
 * The argument is an absolute path resolved by the host. No user source or
 * data crosses the process boundary except on stdin. Only QuickJS evaluates
 * the supplied JavaScript, with no std/os modules, loader or syscall bridge. */
export const sandboxBootstrap = String.raw`
'use strict';
const { getQuickJS } = require(process.argv[1]);
const lines = require('node:readline').createInterface({ input: process.stdin });
let started = false, pending;
const send = value => process.stdout.write(JSON.stringify(value)+'\n');
const fail = () => { process.exitCode = 1; lines.close(); process.stdin.destroy(); };
process.on('unhandledRejection', fail);
process.on('uncaughtException', fail);
function jobs(runtime) {
  const result = runtime.executePendingJobs();
  if (result.error) { result.error.dispose(); throw new Error('Job failed'); }
}
async function run({source,names}) {
  const module = await getQuickJS();
  const runtime = module.newRuntime();
  runtime.setMemoryLimit(16*1024*1024);
  runtime.setMaxStackSize(320*1024);
  const vm = runtime.newContext();
  const start = process.cpuUsage();
  runtime.setInterruptHandler(() => {
    const used=process.cpuUsage(start);
    return used.user+used.system>500000;
  });
  const proxy = vm.newFunction('dispatch',(name,encoded)=>{
    if (pending || vm.typeof(name)!=='string' || vm.typeof(encoded)!=='string') throw new Error('Invalid invocation');
    const tool = vm.getString(name), args = vm.getString(encoded);
    if(!names.includes(tool) || Buffer.byteLength(args)>32768) throw new Error('Unbound call');
    const response = vm.newPromise();
    pending = raw=>{
      const value = vm.newString(raw);
      response.resolve(value);
      value.dispose();
      jobs(runtime);
    };
    send({tool,args});
    return response.handle;
  });
  vm.setProp(vm.global,'dispatch',proxy);
  proxy.dispose();
  const bootstrap = '(function(send,names){delete globalThis.dispatch;const tools=Object.create(null);' +
    'for(const name of names) tools[name]=async function(args={}){return JSON.parse(await send(name,JSON.stringify(args)))};' +
    'Object.defineProperty(globalThis,"tools",{value:Object.freeze(tools)});})(dispatch,'+JSON.stringify(names)+')';
  vm.unwrapResult(vm.evalCode(bootstrap)).dispose();
  const promise = vm.unwrapResult(vm.evalCode('(async()=>{\n'+source+'\n})()'));
  const answer = vm.resolvePromise(promise);
  jobs(runtime);
  const result = vm.unwrapResult(await answer);
  if (pending) throw new Error('Unsettled call');
  const projected = JSON.stringify(vm.dump(result)??null);
  if (Buffer.byteLength(projected)>32768) throw new Error('Oversized result');
  result.dispose();
  promise.dispose();
  vm.dispose();
  runtime.dispose();
  send({output:projected});
  lines.close();
  process.stdin.destroy();
}
lines.on('line',line=>{
  if (!started) { started=true; void run(JSON.parse(line)).catch(fail); return; }
  if (!pending) return fail();
  const resolve = pending;
  pending=undefined;
  resolve(line);
});
`;
