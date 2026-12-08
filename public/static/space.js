/* FLUX MULTI-DEVICE — one peer connection per receiving device. */
const $ = (s) => document.querySelector(s);
const input = $("#workspaceInput"), addButton = $("#addFiles"), fileList = $("#fileList");
const portal = $("#devicePortal"), core = $(".space-core"), status = $("#interactionStatus"), toast = $("#transferToast");
const socket = io({
  transports: ["websocket"],
  upgrade: false,
  reconnection: true,
  reconnectionAttempts: Infinity,
  reconnectionDelay: 1000,
  reconnectionDelayMax: 15000,
  timeout: 20000
});
let files = [], roomCode = null, role = "sender", peers = new Map(), selectedDevices = new Set();
let incoming = null, deviceSelectionInitialized = false;
const knownDeviceIds = new Set();
const CHUNK = 64 * 1024;
const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);

let toastTimer = null;
function notify(message) {
  if (!toast) return;
  toast.textContent = message;
  toast.setAttribute("role", "status");
  toast.setAttribute("aria-live", "polite");
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 3600);
}
function setStatus(message) { if (status) status.textContent = message.toUpperCase(); }
function size(bytes) { return bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes/1024).toFixed(1)} KB` : `${(bytes/1048576).toFixed(2)} MB`; }
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#039;"}[c])); }

addButton?.addEventListener("click", () => input.click());
input?.addEventListener("change", () => {
  const incomingFiles = Array.from(input.files || []);
  if (incomingFiles.length) {
    files.push(...incomingFiles);
    renderFiles();
    notify(`${incomingFiles.length} file${incomingFiles.length === 1 ? "" : "s"} added to your dock.`);
  }
  input.value = "";
});
function renderFiles() {
  if (!fileList) return;
  fileList.innerHTML = "";
  if (!files.length) {
    fileList.innerHTML = '<div class="empty-state"><span>＋</span><p>Your selected files will appear here.</p></div>';
    updateBatchButton();
    return;
  }
  files.forEach((f, i) => {
    const card = document.createElement("div");
    card.className = "file-card flux-file-card";
    card.innerHTML = `<input class="file-check" type="checkbox" data-index="${i}" checked aria-label="Select ${esc(f.name)}"><div class="file-icon" aria-hidden="true">✧</div><strong title="${esc(f.name)}">${esc(f.name)}</strong><small>${size(f.size)}</small><button class="file-remove" type="button" data-remove="${i}" aria-label="Remove ${esc(f.name)}" title="Remove file">×</button>`;
    fileList.appendChild(card);
  });
  fileList.querySelectorAll(".file-check").forEach(c => c.addEventListener("change", updateBatchButton));
  fileList.querySelectorAll("[data-remove]").forEach(button => button.addEventListener("click", () => {
    files.splice(Number(button.dataset.remove), 1);
    renderFiles();
    notify("File removed from the dock.");
  }));
  updateBatchButton();
}
function selectedFiles() {
  return [...document.querySelectorAll(".file-check:checked")]
    .map(c => files[Number(c.dataset.index)]).filter(Boolean);
}
function updateBatchButton() {
  const btn = $("#sendBatch");
  const count = selectedFiles().length;
  if (btn) {
    btn.textContent = count ? `SEND ${count} FILE${count === 1 ? "" : "S"}` : "SELECT FILES TO SEND";
    btn.disabled = count === 0;
  }
  const hint = document.querySelector(".flux-batch-bar span");
  if (hint) hint.textContent = `${count} file${count === 1 ? "" : "s"} selected · choose one or more receiving devices.`;
}

/* Pairing UI */
const overlay = $("#pairOverlay"), pairCode = $("#pairCode"), pairStatus = $("#pairStatus"), qr = $("#qrContainer");
$("#connectDevice")?.addEventListener("click", () => {
  role = "sender"; overlay?.classList.add("active"); qr.innerHTML = "<span>GENERATING CONNECTION...</span>"; pairCode.textContent = "------"; pairStatus.textContent = "CREATING YOUR FLUX ROOM...";
  if (socket.connected) socket.emit("create_room"); else pairStatus.textContent = "CONNECTING TO FLUX...";
});
$("#pairClose")?.addEventListener("click", () => overlay?.classList.remove("active"));
$("#copyPairCode")?.addEventListener("click", async () => { if (!roomCode) return; try { await navigator.clipboard.writeText(roomCode); pairStatus.textContent = "PAIRING CODE COPIED!"; } catch { pairStatus.textContent = "SELECT THE CODE TO COPY IT"; } });

socket.on("connect", () => {
  const queryCode = new URLSearchParams(location.search).get("join");
  if (queryCode) {
    role = "receiver";
    roomCode = queryCode.toUpperCase();
  }

  // Keep the pairing code in memory so receivers can rejoin after a
  // Vercel Function duration timeout/reconnect, even after the URL is cleaned.
  if (role === "receiver" && roomCode) {
    overlay?.classList.add("active");
    pairCode.textContent = roomCode;
    pairStatus.textContent = "JOINING FLUX SPACE...";
    qr.innerHTML = "<span>CONNECTING...</span>";
    socket.emit("join_room", {code: roomCode, device: deviceLabel()});
  } else if (role === "sender" && roomCode && overlay?.classList.contains("active")) {
    pairStatus.textContent = "RECONNECTING — CREATING A NEW ROOM...";
    socket.emit("create_room");
  }
});
socket.on("disconnect", () => {
  setStatus("CONNECTION LOST — RECONNECTING");
  if (role === "receiver") pairStatus.textContent = "CONNECTION LOST — RECONNECTING...";
  closeAllPeers();
});
function deviceLabel() { const ua = navigator.userAgent; return /iPhone|iPad/i.test(ua) ? "iPhone / iPad" : /Android/i.test(ua) ? "Android device" : /Mac/i.test(ua) ? "Mac" : /Windows/i.test(ua) ? "Windows PC" : "Desktop device"; }
socket.on("room_created", d => { roomCode = d.code; pairCode.textContent = d.code; pairStatus.textContent = "WAITING FOR DEVICES — SHARE THE QR OR CODE"; qr.innerHTML = ""; const url = new URL("/space", location.origin); url.searchParams.set("join", d.code); new QRCode(qr, {text:url.toString(), width:160, height:160, colorDark:"#100e0a", colorLight:"#ffffff", correctLevel:QRCode.CorrectLevel.H}); renderDeviceList([]); });
socket.on("paired", async d => { if (d.role === "receiver") { role = "receiver"; pairStatus.textContent = "CONNECTED — WAITING FOR FILES"; qr.innerHTML = '<span style="color:#b18a4b">✦ CONNECTED ✦</span>'; $("#deviceName").textContent = "CONNECTED TO FLUX"; $("#deviceState").textContent = "READY TO RECEIVE"; setStatus("CONNECTED — READY TO RECEIVE"); history.replaceState({}, "", "/space"); } });
socket.on("pairing_error", d => { pairStatus.textContent = String(d.message || "PAIRING FAILED").toUpperCase(); });
socket.on("device_joined", d => { pairStatus.textContent = `${d.device} CONNECTED`; createSenderPeer(d.id, d.device).catch(console.error); });
socket.on("device_list", d => renderDeviceList(d.devices || []));
socket.on("device_left", d => { closePeer(d.id); renderDeviceList([...peers].map(([id,p])=>({id,name:p.name}))); });
socket.on("room_closed", () => { closeAllPeers(); setStatus("SENDER CLOSED THE ROOM"); pairStatus.textContent = "THIS FLUX ROOM HAS CLOSED"; });

function renderDeviceList(devices) {
  const panel = document.querySelector("#fluxDevices") || document.createElement("section");
  if (!panel.id) {
    panel.id = "fluxDevices";
    panel.className = "flux-devices";
    document.querySelector(".file-dock")?.before(panel);
  }
  const liveIds = new Set(devices.map(d => d.id));
  if (!deviceSelectionInitialized) {
    selectedDevices = new Set(devices.map(d => d.id));
    deviceSelectionInitialized = true;
  } else {
    // Select only genuinely new arrivals; preserve deliberate user deselections.
    devices.forEach(d => { if (!knownDeviceIds.has(d.id)) selectedDevices.add(d.id); });
    selectedDevices = new Set([...selectedDevices].filter(id => liveIds.has(id)));
  }
  knownDeviceIds.clear();
  liveIds.forEach(id => knownDeviceIds.add(id));
  panel.innerHTML = `<div class="dock-heading"><div><div class="section-label">CONNECTED DEVICES</div><h2>${devices.length} device${devices.length === 1 ? "" : "s"} available.</h2></div><button type="button" class="flux-select-all">SELECT ALL</button></div><div class="flux-device-list"></div>`;
  const list = panel.querySelector(".flux-device-list");
  if (!devices.length) list.innerHTML = '<div class="empty-state"><span>⌁</span><p>Connect another device to start a transfer.</p></div>';
  devices.forEach(d => {
    const peer = peers.get(d.id);
    const ready = peer?.channel?.readyState === "open";
    const row = document.createElement("label");
    row.className = "flux-device-row";
    row.innerHTML = `<input type="checkbox" class="device-check" value="${esc(d.id)}" ${selectedDevices.has(d.id) ? "checked" : ""}><span class="flux-device-dot"></span><span><strong>${esc(d.name)}</strong><small>${ready ? "DIRECT LINK READY" : "ESTABLISHING LINK…"}</small></span>`;
    list.appendChild(row);
  });
  panel.querySelectorAll(".device-check").forEach(c => c.addEventListener("change", () => {
    if (c.checked) selectedDevices.add(c.value); else selectedDevices.delete(c.value);
    updateBatchButton();
  }));
  const selectAll = panel.querySelector(".flux-select-all");
  selectAll.textContent = devices.length && devices.every(d => selectedDevices.has(d.id)) ? "DESELECT ALL" : "SELECT ALL";
  selectAll.addEventListener("click", () => {
    const allSelected = devices.length && devices.every(d => selectedDevices.has(d.id));
    selectedDevices = allSelected ? new Set() : new Set(devices.map(d => d.id));
    panel.querySelectorAll(".device-check").forEach(c => { c.checked = selectedDevices.has(c.value); });
    selectAll.textContent = allSelected ? "SELECT ALL" : "DESELECT ALL";
    updateBatchButton();
  });
  updateBatchButton();
}

/* Independent WebRTC connection for each receiver. */
function signal(target, kind, payload) { socket.emit("webrtc_signal", {code:roomCode, target, kind, payload}); }
function makePeer(id, name, initiator) {
  closePeer(id);
  const pc = new RTCPeerConnection({iceServers:[{urls:"stun:stun.l.google.com:19302"}]});
  const peer = {pc, channel:null, name:name||"Connected device", pendingIce:[], incoming:null}; peers.set(id, peer);
  pc.onicecandidate = e => { if(e.candidate) signal(id,"ice",e.candidate.toJSON()); };
  pc.onconnectionstatechange = () => { if(pc.connectionState === "failed" || pc.connectionState === "disconnected") setStatus(`${peer.name} LINK INTERRUPTED`); renderDeviceList([...peers].map(([pid,p])=>({id:pid,name:p.name}))); };
  if(initiator) configureChannel(peer, pc.createDataChannel("flux-file-transfer"));
  else pc.ondatachannel = e => configureChannel(peer,e.channel);
  return peer;
}
async function createSenderPeer(id,name) { const peer=makePeer(id,name,true); const offer=await peer.pc.createOffer(); await peer.pc.setLocalDescription(offer); signal(id,"offer",peer.pc.localDescription); }
function configureChannel(peer,ch) { peer.channel=ch; ch.binaryType="arraybuffer"; ch.onopen=()=>{setStatus(`${peer.name} READY`);renderDeviceList([...peers].map(([id,p])=>({id,name:p.name})));}; ch.onmessage=e=>handleIncoming(peer,e.data); ch.onclose=()=>{setStatus(`${peer.name} DISCONNECTED`);}; }
socket.on("webrtc_signal", async d => {
  try {
    if(d.kind === "offer") { const peer=makePeer(d.from,deviceLabel(),false); await peer.pc.setRemoteDescription(d.payload); for(const c of peer.pendingIce) await peer.pc.addIceCandidate(c); peer.pendingIce=[]; const answer=await peer.pc.createAnswer(); await peer.pc.setLocalDescription(answer); signal(d.from,"answer",peer.pc.localDescription); }
    else { const peer=peers.get(d.from); if(!peer) return; if(d.kind === "answer") { await peer.pc.setRemoteDescription(d.payload); for(const c of peer.pendingIce) await peer.pc.addIceCandidate(c); peer.pendingIce=[]; } if(d.kind === "ice") { if(peer.pc.remoteDescription) await peer.pc.addIceCandidate(d.payload); else peer.pendingIce.push(d.payload); } }
  } catch(e) { console.error("WebRTC signaling:",e); setStatus("DEVICE CONNECTION FAILED"); }
});
function closePeer(id) { const p=peers.get(id); if(!p)return; try{p.channel?.close();p.pc?.close();}catch{} peers.delete(id); selectedDevices.delete(id); }
function closeAllPeers(){[...peers.keys()].forEach(closePeer);}

/* Receiver: assemble one file at a time per peer, then download it. */
function handleIncoming(peer,data) {
  if(typeof data !== "string") { if(!peer.incoming)return; peer.incoming.chunks.push(data); peer.incoming.received+=data.byteLength; if(peer.incoming.received>=peer.incoming.size) finishIncoming(peer); return; }
  let m; try{m=JSON.parse(data)}catch{return;}
  if(m.type==="file-start"){peer.incoming={name:m.name,size:m.size,mime:m.mime,chunks:[],received:0};setStatus(`RECEIVING ${m.name}`);if(!m.size)finishIncoming(peer);}
  if(m.type==="file-end"&&peer.incoming&&peer.incoming.received===peer.incoming.size)finishIncoming(peer);
}
function finishIncoming(peer){const f=peer.incoming;if(!f)return;peer.incoming=null;const url=URL.createObjectURL(new Blob(f.chunks,{type:f.mime}));const a=document.createElement("a");a.href=url;a.download=f.name;a.click();setTimeout(()=>URL.revokeObjectURL(url),60000);peer.channel.send(JSON.stringify({type:"file-complete",name:f.name,size:f.size}));notify(`Received ${f.name} from FLUX`);}

async function sendOne(peer,file){const ch=peer.channel;if(!ch||ch.readyState!=="open")throw new Error(`${peer.name} is not ready`);ch.send(JSON.stringify({type:"file-start",name:file.name,size:file.size,mime:file.type||"application/octet-stream"}));let offset=0;while(offset<file.size){if(ch.readyState!=="open")throw new Error(`${peer.name} disconnected`);if(ch.bufferedAmount>1024*1024)await new Promise(resolve=>{const check=()=>{if(ch.readyState!=="open"||ch.bufferedAmount<512*1024){ch.removeEventListener("bufferedamountlow",check);resolve();}};ch.bufferedAmountLowThreshold=256*1024;ch.addEventListener("bufferedamountlow",check);check();});const buf=await file.slice(offset,offset+CHUNK).arrayBuffer();ch.send(buf);offset+=buf.byteLength;setStatus(`SENDING ${file.name} — ${Math.round(offset/file.size*100)}%`);}ch.send(JSON.stringify({type:"file-end"}));}
async function sendBatch(){const batch=selectedFiles();if(!batch.length){notify("Select at least one file first.");return;}const ids=[...selectedDevices];if(!ids.length){notify("Select at least one receiving device.");return;}const targets=ids.map(id=>peers.get(id)).filter(p=>p?.channel?.readyState==="open");if(!targets.length){notify("Selected devices are still connecting.");return;}if(targets.length !== ids.length){notify(`${ids.length-targets.length} selected device(s) are not ready yet. Wait for their direct links.`);return;}const btn=$("#sendBatch");btn.disabled=true;const originalLabel=btn.textContent;btn.textContent="PREPARING TRANSFER…";try{for(const peer of targets){for(const file of batch){await sendOne(peer,file);}}notify(`${batch.length} file(s) queued for ${targets.length} device(s).`);setStatus("BATCH SENT — WAITING FOR RECEIPTS");}catch(e){console.error(e);notify(e.message);setStatus("BATCH TRANSFER INTERRUPTED");}finally{btn.disabled=selectedFiles().length===0;btn.textContent=originalLabel;}}

/* Multi-file selection + one-click batch send. */
const batchBar=document.createElement("div");batchBar.className="flux-batch-bar";batchBar.innerHTML='<span>Select files and recipients, then send the whole batch.</span><button id="sendBatch" type="button">SEND 0 FILES</button>';$(".file-dock")?.appendChild(batchBar);$("#sendBatch").addEventListener("click",sendBatch);

/* Touch-friendly drag/drop: desktop drop adds files; mobile uses the native picker. */
const dropTarget=$("#devicePortal")||$(".space-core");
if(dropTarget){dropTarget.addEventListener("dragover",e=>{e.preventDefault();dropTarget.classList.add("active")});dropTarget.addEventListener("dragleave",()=>dropTarget.classList.remove("active"));dropTarget.addEventListener("drop",e=>{e.preventDefault();dropTarget.classList.remove("active");if(e.dataTransfer?.files?.length){files.push(...Array.from(e.dataTransfer.files));renderFiles();}sendBatch();});}


/* Small interaction refinements: keyboard access, mobile affordances, and clear state. */
document.addEventListener("keydown", event => {
  if (event.key === "Escape") overlay?.classList.remove("active");
});
if (isMobile) {
  document.querySelector(".space-hint")?.replaceChildren(document.createTextNode("TAP ADD FILES TO CHOOSE WHAT TO SEND"));
}
window.addEventListener("online", () => notify("Connection restored. FLUX is back online."));
window.addEventListener("offline", () => notify("You are offline. Reconnect to continue transferring."));
