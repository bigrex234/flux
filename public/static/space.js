/* Flux Workspace — WebRTC transfer protocol v2. */
"use strict";
const $ = s => document.querySelector(s);
const CHUNK = 64 * 1024, MAX_FILE = 256 * 1024 * 1024, MAX_RECEIVED = 512 * 1024 * 1024;
const peerMap = new Map(), earlyIce = new Map(), receipts = new Map();
let earlySignals = [];
let queue = [], devices = [], selectedDevices = new Set(), received = [], currentOffer = null;
let role = "sender", roomCode = "", expiresAt = 0, busy = false, cancelled = false, activeSend = null;
let joining = false, creating = false, connected = false, toastTimer, progressAt = 0, acceptedBytes = 0;
let history = [];
try { const data = JSON.parse(localStorage.getItem("flux-history-v2") || "[]"); if (Array.isArray(data)) history = data.filter(item => item && typeof item.name === "string").slice(0, 30); } catch {}
const safe = s => String(s ?? "");
const bytes = n => n < 1024 ? n + " B" : n < 1024 ** 2 ? (n / 1024).toFixed(1) + " KB" : n < 1024 ** 3 ? (n / 1024 ** 2).toFixed(1) + " MB" : (n / 1024 ** 3).toFixed(2) + " GB";
const id = () => globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + Math.random().toString(36).slice(2);
const el = (tag, cls, text) => {const node=document.createElement(tag); if(cls)node.className=cls;if(text!==undefined)node.textContent=text;return node;};
const deviceLabel = () => /Android/i.test(navigator.userAgent) ? "Android device" : /iPhone|iPad/i.test(navigator.userAgent) ? "iPhone / iPad" : /Mac/i.test(navigator.userAgent) ? "Mac" : /Windows/i.test(navigator.userAgent) ? "Windows PC" : "My device";
try { $("#deviceName").value = localStorage.getItem("flux-device-name") || deviceLabel(); } catch { $("#deviceName").value = deviceLabel(); }
$("#deviceName").addEventListener("change", () => {try{localStorage.setItem("flux-device-name",$("#deviceName").value.trim());}catch{}});
function notify(text) {const toast=$("#transferToast");toast.textContent=text;toast.classList.add("show");clearTimeout(toastTimer);toastTimer=setTimeout(()=>toast.classList.remove("show"),3800);}
function status(text) {$("#activityStatus").textContent=text;}
function pairStatus(text) {$("#pairStatus").textContent=text;}
function rowText(name, detail) {const node=el("div","row-text");node.append(el("strong","",name),el("small","",detail));return node;}
function saveHistory(name, size, direction, outcome, peer) {history.unshift({name,size,direction,outcome,peer,at:Date.now()});history=history.slice(0,30);try{localStorage.setItem("flux-history-v2",JSON.stringify(history));}catch{}renderHistory();}
function renderHistory() {
 const list=$("#historyList"); list.replaceChildren();
 if(!history.length){list.append(el("p","empty-message","No transfers yet."));return;}
 for(const item of history){const row=el("div","history-row");const date = new Date(item.at); row.append(el("span","row-icon",item.direction==="Received"?"↓":"→"),rowText(item.name,`${item.direction} · ${bytes(Number(item.size)||0)} · ${isNaN(date.getTime())?"":date.toLocaleString()}${item.peer?" · "+item.peer:""}`),el("span", "result"+(item.outcome==="Complete"?"":" failed"),safe(item.outcome)));list.append(row);}
}
$("#clearHistory").addEventListener("click",()=>{history=[];try{localStorage.removeItem("flux-history-v2");}catch{}renderHistory();});
renderHistory();
function renderReceived(){
 const container=$("#receivedFiles");container.replaceChildren();
 for(const f of received){const row=el("div","received-row");row.append(el("span","row-icon","↓"),rowText(f.name,bytes(f.size)+" · Ready to save"));const download=el("button","button primary compact","Save");download.addEventListener("click",()=>{const a=el("a");a.href=f.url;a.download=f.name;document.body.append(a);a.click();a.remove();});const remove=el("button","button secondary compact","Remove");remove.addEventListener("click",()=>{URL.revokeObjectURL(f.url);received=received.filter(x=>x!==f);renderReceived();});row.append(download,remove);container.append(row);}
}
function addFiles(files){
 if(role!=="sender"||busy)return;
 let count=0, oversized=0;
 for(const file of files){if(file.size>MAX_FILE){oversized++;continue;}if(queue.some(q=>q.file.name===file.name&&q.file.size===file.size&&q.file.lastModified===file.lastModified))continue;queue.push({id:id(),file,selected:true});count++;}
 renderQueue();if(oversized)notify(`${oversized} file(s) exceed the 256 MB per-file limit.`);else if(count)notify(`${count} file(s) added.`);
}
function renderQueue(){
 const list=$("#fileList");list.replaceChildren();
 $("#fileToolbar").hidden=!queue.length;$("#selectFiles").checked=queue.length>0&&queue.every(q=>q.selected);$("#selectFiles").indeterminate=queue.some(q=>q.selected)&&!queue.every(q=>q.selected);
 for(const q of queue){const f=q.file,row=el("div","file-row"),check=el("input");check.type="checkbox";check.checked=q.selected;check.disabled=busy;check.setAttribute("aria-label","Select "+f.name);check.onchange=()=>{q.selected=check.checked;renderQueue();};const ext=f.name.includes(".")?f.name.split(".").pop().slice(0,4).toUpperCase():"FILE";const remove=el("button","icon-btn","×");remove.setAttribute("aria-label","Remove "+f.name);remove.disabled=busy;remove.onclick=()=>{queue=queue.filter(x=>x!==q);renderQueue();};row.append(check,el("span","row-icon",ext),rowText(f.name,bytes(f.size)),remove);list.append(row);}
 const total=queue.reduce((sum,q)=>sum+q.file.size,0);$("#queueSummary").textContent=queue.length?`${queue.length} file(s) · ${bytes(total)} · up to 256 MB each`:"Add files up to 256 MB each.";
 $("#selectFiles").disabled=busy;$("#clearFiles").disabled=busy;$("#addFiles").disabled=busy;$("#dropZone").disabled=busy;updateSend();
}
$("#selectFiles").onchange=e=>{for(const q of queue)q.selected=e.target.checked;renderQueue();};
$("#clearFiles").onclick=()=>{queue=[];renderQueue();};
$("#addFiles").onclick=$("#dropZone").onclick=()=>$("#workspaceInput").click();
$("#workspaceInput").onchange=e=>{addFiles([...e.target.files]);e.target.value="";};
const drop=$("#dropZone");
for(const event of ["dragenter","dragover"])drop.addEventListener(event,e=>{e.preventDefault();if(!busy)drop.classList.add("dragging");});
for(const event of ["dragleave","drop"])drop.addEventListener(event,e=>{e.preventDefault();drop.classList.remove("dragging");if(event==="drop")addFiles([...e.dataTransfer.files]);});
document.addEventListener("dragover",e=>{if(e.dataTransfer?.types.includes("Files"))e.preventDefault();});document.addEventListener("drop",e=>{if(e.dataTransfer?.types.includes("Files"))e.preventDefault();});
function ready(peer){return peer?.channel?.readyState==="open";}
function updateSend(){
 const items=queue.filter(q=>q.selected), targets=[...selectedDevices].map(x=>peerMap.get(x));
 $("#selectionSummary").textContent=items.length?`${items.length} selected · ${bytes(items.reduce((s,q)=>s+q.file.size,0))}`:"No files selected";
 $("#sendHint").textContent=busy?"Transfer in progress.":!targets.length?"Connect and select a device to send.":targets.every(ready)?`${targets.length} recipient(s) selected.`:"Waiting for selected devices to connect.";
 $("#sendBatch").textContent=busy?"Sending…":items.length?`Send ${items.length} file${items.length===1?"":"s"} →`:"Send files →";
 $("#sendBatch").disabled=busy||role!=="sender"||!items.length||!targets.length||!targets.every(ready);
}
function renderDevices(){
 const list=$("#deviceList");list.replaceChildren();
 if(!devices.length){list.append(el("p","empty-message",role==="sender"?"No devices connected yet.":"Join a room to connect to the sender."));updateSend();return;}
 if(role==="sender"&&devices.length>1){const toolbar=el("div","file-toolbar");const label=el("label","check-label");const all=el("input");all.type="checkbox";all.checked=devices.every(d=>selectedDevices.has(d.id));all.indeterminate=selectedDevices.size>0&&!all.checked;all.disabled=busy;all.onchange=()=>{selectedDevices=new Set(all.checked?devices.map(d=>d.id):[]);renderDevices();};label.append(all,document.createTextNode(" Select all devices"));toolbar.append(label);list.append(toolbar);}
 for(const d of devices){const row=el("label","device-row"),isReady=ready(peerMap.get(d.id));if(role==="sender"){const check=el("input");check.type="checkbox";check.checked=selectedDevices.has(d.id);check.disabled=busy;check.setAttribute("aria-label","Select "+d.name);check.onchange=()=>{if(check.checked)selectedDevices.add(d.id);else selectedDevices.delete(d.id);renderDevices();};row.append(check);}row.append(el("span","device-state"+(isReady?" ready":"")),rowText(d.name,isReady?"Direct connection ready":"Connecting…"));list.append(row);}
 updateSend();
}
function syncDevices(next){
 const oldIds=new Set(devices.map(d=>d.id));devices=next;
 for(const d of devices)if(!oldIds.has(d.id))selectedDevices.add(d.id);
 for(const key of [...selectedDevices])if(!devices.some(x=>x.id===key))selectedDevices.delete(key);
 renderDevices();
}
const socket = typeof io==="function" ? io({transports:["websocket"],reconnectionDelay:1000,reconnectionDelayMax:10000,timeout:15000}) : null;
function emit(event,data){if(socket?.connected){if(data===undefined)socket.emit(event);else socket.emit(event,data);}}
function connectionState(ok){connected=ok;const node=$("#connectionStatus");node.classList.toggle("online",ok);node.replaceChildren(el("span","live-dot"),document.createTextNode(ok?" Online":" Offline"));$("#createRoom").disabled=!ok||creating;$("#joinRoom").disabled=!ok||joining; }
function roomReset(message){
 roomCode="";expiresAt=0;earlySignals=[];joining=false;creating=false;acceptedBytes=0;
 if(activeSend)cancelled=true;
 for(const key of [...peerMap.keys()])closePeer(key);
 earlyIce.clear();syncDevices([]);$("#roomInfo").hidden=true;$("#roomEmpty").hidden=false;$("#leaveRoom").hidden=true;$("#joinRoom").hidden=false;$("#joinCode").disabled=false;connectionState(connected);pairStatus(message||"");
}
function switchMode(mode){
 if(mode!==role&&(busy||[...peerMap.values()].some(p=>p.incoming)||currentOffer)){notify("Finish or cancel the current transfer first.");return;}
 if(mode!==role){emit("leave_room");roomReset("");role=mode;}
 $("#sendMode").setAttribute("aria-pressed",String(role==="sender"));$("#receiveMode").setAttribute("aria-pressed",String(role==="receiver"));
 $(".files-panel").hidden=role==="receiver";$("#senderPair").hidden=role==="receiver";$("#receiverPair").hidden=role==="sender";
 $("#pairSubtitle").textContent=role==="sender"?"Create a room and share your code.":"Enter a code from the sending device.";
 renderDevices();
}
$("#sendMode").onclick=()=>switchMode("sender");$("#receiveMode").onclick=()=>switchMode("receiver");
$("#createRoom").onclick=()=>{if(!connected||creating)return;creating=true;connectionState(connected);pairStatus("Creating a room…");emit("create_room",{device:$("#deviceName").value.trim()||deviceLabel()});};
function join(code){if(!connected||joining||! /^[A-Z0-9]{6}$/.test(code))return;joining=true;connectionState(connected);pairStatus("Joining room…");emit("join_room",{code,device:$("#deviceName").value.trim()||deviceLabel()});}
$("#receiverPair").onsubmit=e=>{e.preventDefault();join($("#joinCode").value.trim().toUpperCase());};
$("#closeRoom").onclick=$("#leaveRoom").onclick=()=>{if(busy){notify("Cancel the current transfer first.");return;}emit("leave_room");roomReset("Room closed.");};
const shareLink=()=>{const u=new URL("/space",location.origin);u.searchParams.set("join",roomCode);return u.href;};
async function copy(text){try{await navigator.clipboard.writeText(text);notify("Copied to clipboard.");}catch{window.prompt("Copy this value:",text);}}
$("#copyCode").onclick=()=>roomCode&&copy(roomCode);$("#copyLink").onclick=()=>roomCode&&copy(shareLink());
const params=new URLSearchParams(location.search), initialCode=(params.get("join")||"").toUpperCase();
if(params.get("mode")==="receive"||/^[A-Z0-9]{6}$/.test(initialCode)){switchMode("receiver");$("#joinCode").value=initialCode;}
if(socket){
 socket.on("connect",()=>{connectionState(true);if(initialCode&&role==="receiver"&&!roomCode&&$("#joinCode").value===initialCode&&params.has("join")){params.delete("join");historyReplace();join(initialCode);}else pairStatus("Ready to connect.");});
 socket.on("disconnect",()=>{connectionState(false);roomReset("Connection lost. Re-pair after reconnecting.");status("Connection interrupted.");});
 socket.on("connect_error",()=>{connectionState(false);pairStatus("Unable to reach the pairing service. Retrying…");});
 socket.on("room_created",d=>{if(role!=="sender"||!creating)return;creating=false;roomCode=d.code;expiresAt=Date.now()+(d.ttl||1800)*1000;$("#pairCode").textContent=roomCode;$("#roomInfo").hidden=false;$("#roomEmpty").hidden=true;connectionState(connected);pairStatus("Waiting for devices to join.");const qr=$("#qrContainer");qr.replaceChildren();if(typeof QRCode==="function"){new QRCode(qr,{text:shareLink(),width:144,height:144,colorDark:"#152234",colorLight:"#fff"});$("#qrHint").textContent="Scan with another device or share the link.";}else $("#qrHint").textContent="QR unavailable. Use the code or copy link instead.";});
 socket.on("paired",d=>{if(role!=="receiver"||!joining)return;joining=false;roomCode=d.code||$("#joinCode").value.trim().toUpperCase();$("#joinCode").disabled=true;$("#joinRoom").hidden=true;$("#leaveRoom").hidden=false;connectionState(connected);syncDevices([{id:d.senderId,name:d.senderName||"Sender"}]);pairStatus("Paired. Establishing a direct connection…");historyReplace();const queued=earlySignals.splice(0);for(const signal of queued)handleSignal(signal);});
 socket.on("pairing_error",d=>{joining=false;creating=false;earlySignals=[];connectionState(connected);pairStatus(d.message||"Pairing failed.");});
 socket.on("device_joined",d=>{if(role!=="sender"||!roomCode)return;if(!devices.some(x=>x.id===d.id))syncDevices([...devices,{id:d.id,name:d.device}]);createSenderPeer(d.id,d.device).catch(()=>{closePeer(d.id);pairStatus("Could not establish peer connection.");});});
 socket.on("device_list",d=>{if(role==="sender")syncDevices(d.devices||[]);});
 socket.on("device_left",d=>{closePeer(d.id);syncDevices(devices.filter(x=>x.id!==d.id));});
 socket.on("room_closed",()=>{roomReset("The pairing room has closed.");status("Room closed.");});
 socket.on("webrtc_signal",handleSignal);
} else {connectionState(false);pairStatus("Socket.IO could not load. Check your connection and reload.");}
function historyReplace(){window.history.replaceState({}, "", "/space?mode=receive");}
setInterval(()=>{if(!expiresAt)return;const remaining=Math.max(0,Math.ceil((expiresAt-Date.now())/1000));$("#roomExpiry").textContent=`${Math.floor(remaining/60)}:${String(remaining%60).padStart(2,"0")} remaining`;if(!remaining&&!busy){emit("leave_room");roomReset("Room expired. Create a new one.");}},1000);
/* Signaling and peer management. */
const signal=(target,kind,payload)=>emit("webrtc_signal",{code:roomCode,target,kind,payload});
function peerFor(pid,name,initiator){
 closePeer(pid);const pc=new RTCPeerConnection({iceServers:[{urls:"stun:stun.l.google.com:19302"}]});const peer={id:pid,name,pc,channel:null,ice:earlyIce.get(pid)||[],incoming:null};earlyIce.delete(pid);peerMap.set(pid,peer);
 pc.onicecandidate=e=>{if(e.candidate)signal(pid,"ice",e.candidate.toJSON());};
 pc.onconnectionstatechange=()=>{if(pc.connectionState==="failed"){pairStatus("Direct connection failed. Try a different network and re-pair.");closePeer(pid);}renderDevices();};
 if(initiator)configureChannel(peer,pc.createDataChannel("flux-v2",{ordered:true}));else pc.ondatachannel=e=>configureChannel(peer,e.channel);return peer;
}
async function createSenderPeer(pid,name){if(peerMap.has(pid))return;const p=peerFor(pid,name,true);await p.pc.setLocalDescription(await p.pc.createOffer());signal(pid,"offer",p.pc.localDescription);}
async function flushIce(p){for(const c of p.ice.splice(0))await p.pc.addIceCandidate(c);}
async function handleSignal(d){
 if(role==="receiver"&&joining&&!roomCode){if(earlySignals.length<64)earlySignals.push(d);return;}
 if(!roomCode||!devices.some(x=>x.id===d.from))return;
 try{
  let p=peerMap.get(d.from);
  if(d.kind==="offer"&&role==="receiver"){p=peerFor(d.from,devices.find(x=>x.id===d.from)?.name||"Sender",false);await p.pc.setRemoteDescription(d.payload);await flushIce(p);await p.pc.setLocalDescription(await p.pc.createAnswer());signal(d.from,"answer",p.pc.localDescription);}
  else if(d.kind==="answer"&&role==="sender"&&p){await p.pc.setRemoteDescription(d.payload);await flushIce(p);}
  else if(d.kind==="ice"){if(!p){const list=earlyIce.get(d.from)||[];if(list.length<64)list.push(d.payload);earlyIce.set(d.from,list);}else if(p.pc.remoteDescription)await p.pc.addIceCandidate(d.payload);else if(p.ice.length<64)p.ice.push(d.payload);}
 }catch(e){console.warn("Signal failed:",e);pairStatus("Connection could not be established. Try pairing again.");}
}
function sendControl(p,message){if(!ready(p))throw Error("Device disconnected.");p.channel.send(JSON.stringify(message));}
function configureChannel(p,ch){
 p.channel=ch;ch.binaryType="arraybuffer";
 ch.onopen=()=>{pairStatus("Direct connection ready.");renderDevices();};
 ch.onmessage=e=>handleMessage(p,e.data);
 ch.onclose=()=>{if(peerMap.get(p.id)===p){closePeer(p.id);renderDevices();pairStatus("A direct connection was interrupted.");}};
 ch.onerror=()=>{if(peerMap.get(p.id)===p)closePeer(p.id);};
}
function closePeer(pid){
 const p=peerMap.get(pid);if(!p)return;peerMap.delete(pid);
 if(p.incoming)abortIncoming(p,"Interrupted");
 if(currentOffer?.peer===p)finishOffer(false);
 for(const [key,w] of [...receipts])if(w.peer===p){clearTimeout(w.timer);receipts.delete(key);w.reject(Error("Device disconnected."));}
 try{p.channel?.close();p.pc.close();}catch{}
}
function waitResponse(p,transferId,timeout=20000){return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{receipts.delete(transferId);reject(Error("Device response timed out."));},timeout);receipts.set(transferId,{peer:p,resolve,reject,timer});});}
function settle(p,m){const w=receipts.get(m.id);if(!w||w.peer!==p)return;clearTimeout(w.timer);receipts.delete(m.id);w.resolve(m.type);}
function progress(name,done,total,started,detail,force=false){
 const now=performance.now();if(!force&&now-progressAt<150)return;progressAt=now;const pct=total?Math.min(100,Math.round(done/total*100)):100;$("#activeTransfer").hidden=false;$("#transferName").textContent=name;$("#transferProgress").value=pct;$("#progressPercent").textContent=pct+"%";$("#transferDetails").textContent=`${detail} · ${bytes(done)} / ${bytes(total)}`;$("#transferSpeed").textContent=done?bytes(done/Math.max(.1,(now-started)/1000))+"/s":"";
}
/* Receiver explicitly accepts before bytes are sent; never auto-download files. */
const dialog=$("#incomingDialog");
function finishOffer(accept){
 const offer=currentOffer;if(!offer)return;currentOffer=null;clearTimeout(offer.timer);if(dialog.open)dialog.close();
 const p=offer.peer,m=offer.meta;if(!ready(p))return;
 if(!accept){try{sendControl(p,{type:"decline",id:m.id});}catch{}return;}
 const used=received.reduce((n,x)=>n+x.size,0);
 if(m.size+used+acceptedBytes>MAX_RECEIVED){sendControl(p,{type:"decline",id:m.id});notify("Remove saved files to make room for another transfer.");return;}
 p.incoming={...m,chunks:[],received:0,started:performance.now()};acceptedBytes+=m.size;status("Receiving a file…");progress(m.name,0,m.size,p.incoming.started,"Receiving",true);$("#cancelTransfer").hidden=false;sendControl(p,{type:"accept",id:m.id});
}
$("#acceptIncoming").onclick=()=>finishOffer(true);$("#declineIncoming").onclick=()=>finishOffer(false);dialog.addEventListener("cancel",e=>{e.preventDefault();finishOffer(false);});
function validOffer(m){return typeof m.id==="string"&&m.id.length<=100&&typeof m.name==="string"&&m.name.length>0&&m.name.length<=255&&Number.isSafeInteger(m.size)&&m.size>=0&&m.size<=MAX_FILE;}
function abortIncoming(p,outcome){const f=p.incoming;if(!f)return;p.incoming=null;acceptedBytes=Math.max(0,acceptedBytes-f.size);saveHistory(f.name,f.size,"Received",outcome,p.name);$("#cancelTransfer").hidden=true;status("Transfer "+outcome.toLowerCase()+".");}
function finishIncoming(p){
 const f=p.incoming;if(!f)return;p.incoming=null;acceptedBytes=Math.max(0,acceptedBytes-f.size);
 try{const blob=new Blob(f.chunks,{type:"application/octet-stream"});received.push({name:f.name,size:f.size,url:URL.createObjectURL(blob)});renderReceived();saveHistory(f.name,f.size,"Received","Complete",p.name);progress(f.name,f.size,f.size,f.started,"Received",true);status("File ready to save.");sendControl(p,{type:"complete",id:f.id});notify("File received. Select Save to download.");}catch{saveHistory(f.name,f.size,"Received","Failed",p.name);try{sendControl(p,{type:"error",id:f.id});}catch{}status("Could not save received bytes.");}finally{$("#cancelTransfer").hidden=true;}
}
function handleMessage(p,data){
 if(typeof data!=="string"){const f=p.incoming;if(role!=="receiver"||!f||!(data instanceof ArrayBuffer))return;if(data.byteLength>CHUNK||f.received+data.byteLength>f.size){try{sendControl(p,{type:"error",id:f.id});}catch{}abortIncoming(p,"Failed");closePeer(p.id);return;}f.chunks.push(data);f.received+=data.byteLength;progress(f.name,f.received,f.size,f.started,"Receiving");return;}
 let m;try{m=JSON.parse(data);}catch{return;}if(!m||typeof m!=="object")return;
 if(role==="sender"&&["accept","decline","complete","error","cancel"].includes(m.type)){if(m.type==="cancel"&&activeSend?.id===m.id&&activeSend.peer===p)cancelled=true;settle(p,m);return;}
 if(role!=="receiver")return;
 if(m.type==="offer"&&validOffer(m)){
  if(currentOffer||p.incoming||acceptedBytes){sendControl(p,{type:"decline",id:m.id});return;}
  currentOffer={peer:p,meta:{id:m.id,name:m.name.replace(/[\\/\u0000-\u001f]/g,"_"),size:m.size},timer:setTimeout(()=>finishOffer(false),55000)};
  $("#incomingDetails").textContent=`${p.name} wants to send ${currentOffer.meta.name} (${bytes(m.size)}). Accept only if you recognize the sender.`;dialog.showModal();
 }else if(m.type==="end"&&p.incoming?.id===m.id){if(p.incoming.received===p.incoming.size)finishIncoming(p);else {sendControl(p,{type:"error",id:m.id});abortIncoming(p,"Failed");}}
 else if(m.type==="cancel"){if(currentOffer?.meta.id===m.id&&currentOffer.peer===p)finishOffer(false);if(p.incoming?.id===m.id)abortIncoming(p,"Cancelled");}
}
async function waitBuffer(p){const start=performance.now();while(p.channel.bufferedAmount>1024*1024){if(cancelled||!ready(p))throw Error("Transfer interrupted.");if(performance.now()-start>20000)throw Error("Connection stalled.");await new Promise(r=>setTimeout(r,50));}}
async function sendFile(p,file){
 const transferId=id(),started=performance.now();activeSend={id:transferId,peer:p};
 try{
  status("Waiting for receiver approval…");progress(file.name,0,file.size,started,"Awaiting approval",true);
  const approval=waitResponse(p,transferId,60000);sendControl(p,{type:"offer",id:transferId,name:file.name,size:file.size});
  const answer=await approval;if(cancelled)throw Error("Cancelled.");if(answer==="decline"){saveHistory(file.name,file.size,"Sent","Declined",p.name);return false;}if(answer!=="accept")throw Error("Receiver rejected transfer.");
  let offset=0;const transferStart=performance.now();status("Sending to "+p.name+"…");
  while(offset<file.size){if(cancelled||!ready(p))throw Error(cancelled?"Cancelled.":"Device disconnected.");await waitBuffer(p);const chunk=await file.slice(offset,offset+CHUNK).arrayBuffer();if(cancelled||!ready(p))throw Error("Transfer interrupted.");p.channel.send(chunk);offset+=chunk.byteLength;progress(file.name,offset,file.size,transferStart,"Sending");}
  if(cancelled)throw Error("Cancelled.");const ack=waitResponse(p,transferId,90000);sendControl(p,{type:"end",id:transferId});status("Awaiting delivery confirmation…");if(await ack!=="complete")throw Error("Receiver could not confirm delivery.");progress(file.name,file.size,file.size,transferStart,"Delivered",true);saveHistory(file.name,file.size,"Sent","Complete",p.name);return true;
 }catch(e){try{sendControl(p,{type:"cancel",id:transferId});}catch{}saveHistory(file.name,file.size,"Sent",cancelled?"Cancelled":"Failed",p.name);throw e;}finally{const waiting=receipts.get(transferId);if(waiting){clearTimeout(waiting.timer);receipts.delete(transferId);}activeSend=null;}
}
$("#sendBatch").onclick=async()=>{
 if(busy)return;const batch=queue.filter(q=>q.selected).map(q=>q.file),targets=[...selectedDevices].map(x=>peerMap.get(x));if(!batch.length||!targets.length||!targets.every(ready))return;
 busy=true;cancelled=false;$("#cancelTransfer").hidden=false;renderQueue();renderDevices();let ok=0,declined=0,failed=0;
 try{for(const p of targets){for(const f of batch){if(cancelled)break;try{if(await sendFile(p,f))ok++;else declined++;}catch(e){failed++;notify(e.message||"Transfer failed.");} }if(cancelled)break;}status(cancelled?`Cancelled · ${ok} delivered`:`${ok} delivered · ${declined} declined · ${failed} failed`); }
 finally{busy=false;cancelled=false;$("#cancelTransfer").hidden=true;renderQueue();renderDevices();}
};
$("#cancelTransfer").onclick=()=>{
 if(activeSend){cancelled=true;const {id,peer}=activeSend;try{sendControl(peer,{type:"cancel",id});}catch{}settle(peer,{id,type:"cancel"});}
 else for(const p of peerMap.values())if(p.incoming){try{sendControl(p,{type:"cancel",id:p.incoming.id});}catch{}abortIncoming(p,"Cancelled");}
};
window.addEventListener("offline",()=>notify("Network connection lost."));
window.addEventListener("beforeunload",()=>{for(const f of received)URL.revokeObjectURL(f.url);});
renderQueue();renderDevices();
