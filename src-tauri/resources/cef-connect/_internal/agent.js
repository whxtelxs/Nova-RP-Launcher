// CEF 103 (branch 5060), x64. Runs only in the standalone launcher renderer.
// No addresses from ragemp_v.exe and no changes to index.rui are used.
'use strict';
// Prepended by the helper with JSON serialization, never executable user input.
if (!/^[a-zA-Z0-9.-]{1,253}$/.test(grandConnectTarget.ip) ||
    !Number.isInteger(grandConnectTarget.port) || grandConnectTarget.port < 1 || grandConnectTarget.port > 65535)
    throw new Error('Invalid server address');
if (Process.pointerSize !== 8) throw new Error('Only x64 is supported');
if (!/^Local\\GrandConnect-[a-f0-9]{32}$/.test(grandConnectClaim)) throw new Error('Invalid connection claim');
const cef = Process.getModuleByName('libcef.dll');
const version = new NativeFunction(cef.getExportByName('cef_version_info'), 'int', ['int']);
if (version(0) !== 103) throw new Error('This probe requires CEF 103');

const currentContext = new NativeFunction(cef.getExportByName('cef_v8context_get_current_context'), 'pointer', []);
const freeString = new NativeFunction(cef.getExportByName('cef_string_userfree_utf16_free'), 'void', ['pointer']);
let pending = 'inspect';
let busy = false;
let waitingReported = false;
let observedCall = false;
let stopped = false;
let claimHandle = null;
const kernel = Process.getModuleByName('kernel32.dll');
const createMutex = new SystemFunction(kernel.getExportByName('CreateMutexW'), 'pointer', ['pointer','int','pointer']);
const closeHandle = new NativeFunction(kernel.getExportByName('CloseHandle'), 'int', ['pointer']);

// All agents in this launch share a random name. Creation is atomic across
// renderers; keep the winning handle alive until every agent has stopped.
function claimConnection() {
    const name = Memory.allocUtf16String(grandConnectClaim);
    const result = createMutex(ptr(0), 0, name);
    if (result.value.isNull()) throw new Error('Cannot claim the connection: ' + result.lastError);
    if (result.lastError === 183) { closeHandle(result.value); return false; }
    claimHandle = result.value;
    return true;
}

function member(object, offset, result, parameters) {
    if (object.isNull() || object.readU64().toNumber() < offset + 8) throw new Error('Unexpected CEF structure size');
    const address = object.add(offset).readPointer();
    if (address.compare(cef.base) < 0 || address.compare(cef.base.add(cef.size)) >= 0) throw new Error('CEF method is outside libcef');
    return new NativeFunction(address, result, parameters);
}
function release(object) {
    if (!object.isNull()) member(object, 16, 'int', ['pointer'])(object);
}
function cefText(pointer) {
    if (pointer.isNull()) return '';
    const length = pointer.add(8).readU64().toNumber();
    if (length > 32768) throw new Error('Unexpected CEF string length');
    return length ? pointer.readPointer().readUtf16String(length) : '';
}
function textArgument(value) {
    const data = Memory.allocUtf16String(value);
    const structure = Memory.alloc(24);
    structure.writePointer(data);
    structure.add(8).writeU64(value.length);
    structure.add(16).writePointer(ptr(0));
    return {data, structure};
}

// The installed Vue handler performs history/storage updates, resource download
// and the eventual game launch. Never skip directly to mp.launchGame.
const inspection = `(function(){
    var api=window.rageApi, root=document.getElementById('app');
    var queue=root && root.__vue__ ? [root.__vue__] : [], seen=[], found=[];
    while(queue.length && seen.length<50){
        var value=queue.shift();
        if(!value || seen.indexOf(value)!==-1)continue;
        seen.push(value);
        if(typeof value.launchGame==='function' && typeof value.close==='function')found.push(value);
        if(value.$children)queue=queue.concat(value.$children);
    }
    var state={url:location.href,ready:document.readyState,
        isLauncher:!!(api && api.isALauncher),
        bridge:!!(api && typeof api.launchGame==='function' && window.mp && typeof mp.download==='function'),
        mock:!!(api && typeof api.launchGame==='function' && /UI: Joining game/.test(String(api.launchGame))),
        components:found.length};
    return {state:state,component:found.length===1?found[0]:null};
})()`;
const inspectCode = `JSON.stringify((${inspection}).state)`;
const connectCode = `(function(){
    var result=${inspection};
    var state=result.state;
    if(!state.isLauncher || !state.bridge || state.mock || state.components!==1)
        return JSON.stringify({scheduled:false,reason:'State changed',state:state});
    if(window.__grandNativeConnectOnce)
        return JSON.stringify({scheduled:false,reason:'Already requested'});
    window.__grandNativeConnectOnce=true;
    setTimeout(function(){
        if(!window.rageApi || !rageApi.isALauncher)return;
        result.component.launchGame(${JSON.stringify(grandConnectTarget)},true);
    },0);
    return JSON.stringify({scheduled:true,delayMs:0,ip:${JSON.stringify(grandConnectTarget.ip)},port:${grandConnectTarget.port}});
})()`;

function evaluate(context, code) {
    const source = textArgument(code);
    const url = textArgument('grand-connect-probe');
    const returned = Memory.alloc(8), exception = Memory.alloc(8);
    returned.writePointer(ptr(0)); exception.writePointer(ptr(0));
    const ok = member(context,104,'int',['pointer','pointer','pointer','int','pointer','pointer'])(
        context, source.structure, url.structure, 1, returned, exception);
    const value = returned.readPointer(), error = exception.readPointer();
    try {
        if (!ok || !error.isNull() || value.isNull()) throw new Error('CEF evaluation failed');
        if (!member(value,104,'int',['pointer'])(value)) throw new Error('Expected a string result');
        const raw = member(value,192,'pointer',['pointer'])(value);
        try { return JSON.parse(cefText(raw)); } finally { if(!raw.isNull()) freeString(raw); }
    } finally { release(value); release(error); }
}

function inspectAndConnect(context) {
    if(stopped || !pending)return;
    const state=evaluate(context,inspectCode);
    if(!(state.isLauncher && state.bridge && !state.mock && state.components===1)) {
        if(!waitingReported)send({kind:'waiting-for-page',result:state});
        waitingReported=true;
        return;
    }
    pending=null;
    if(stopped)return;
    // Keep this existing renderer/V8 call. A Python round trip followed by
    // another native call previously cost a full 15-second refresh.
    if(!claimConnection()) {send({kind:'claimed-by-another-renderer'});return;}
    if(stopped)return;
    send({kind:'inspect',result:state});
    const result=evaluate(context,connectCode);
    send({kind:'connect',result});
}

function onCefCall() {
    if (stopped || !pending || busy) return;
    busy=true;
    let context=ptr(0), frame=ptr(0);
    try {
        // This callback runs on the thread already executing the RUI's V8 call.
        context=currentContext();
        if(!observedCall) {send({kind:'cef-call',contextPresent:!context.isNull()});observedCall=true;}
        if(context.isNull())return;
        frame=member(context,64,'pointer',['pointer'])(context);
        if(frame.isNull() || !member(frame,152,'int',['pointer'])(frame))return;
        const raw=member(frame,192,'pointer',['pointer'])(frame);
        let url;
        try { url=cefText(raw); } finally { if(!raw.isNull())freeString(raw); }
        if(!/^https:\/\/rui\/(?:index\.html)?$/.test(url))return;
        inspectAndConnect(context);
    } catch(error) {
        pending=null;
        send({kind:'error',message:String(error)});
    } finally {
        try { release(frame); release(context); } catch(error) {send({kind:'release-error',message:String(error)});}
        busy=false;
    }
}

// Readiness is the trigger; inspection and scheduling share the same V8 call.
// The page's zero-delay task lets the current CEF callback unwind first.
const listeners = [
    Interceptor.attach(cef.getExportByName('cef_process_message_create'), {onLeave:onCefCall}),
    Interceptor.attach(cef.getExportByName('cef_v8value_create_function'), {onLeave:onCefCall})
];
rpc.exports = {
    stop() {
        stopped=true;
        pending=null;
        listeners.forEach(listener=>listener.detach());
        return new Promise(resolve=>{
            function finish() {if(busy)setTimeout(finish,1);else resolve(true);}
            finish();
        });
    },
    releaseClaim() {
        if(!stopped || busy)throw new Error('Stop every agent before releasing the claim');
        if(claimHandle!==null) {closeHandle(claimHandle);claimHandle=null;}
        return true;
    }
};
send({kind:'ready',cefMajor:version(0),pid:Process.id});
