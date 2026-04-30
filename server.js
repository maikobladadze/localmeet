const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

const PORT = 3000;

function parseFrame(buf) {
  let i = 0;
  const op = buf[i++] & 0x0f;
  const masked = (buf[i] & 0x80) !== 0;
  let len = buf[i++] & 0x7f;
  if (len === 126) { len = buf.readUInt16BE(i); i += 2; }
  else if (len === 127) { len = Number(buf.readBigUInt64BE(i)); i += 8; }
  let key = null;
  if (masked) { key = buf.slice(i, i+4); i += 4; }
  const pay = Buffer.from(buf.slice(i, i+len));
  if (masked) for (let j=0;j<pay.length;j++) pay[j]^=key[j%4];
  return { op, pay, total: i+len };
}

function buildFrame(str) {
  const p = Buffer.from(str,'utf8'), l = p.length;
  const h = l<126?Buffer.alloc(2):l<65536?Buffer.alloc(4):Buffer.alloc(10);
  h[0]=0x81;
  if(l<126) h[1]=l;
  else if(l<65536){h[1]=126;h.writeUInt16BE(l,2);}
  else{h[1]=127;h.writeBigUInt64BE(BigInt(l),2);}
  return Buffer.concat([h,p]);
}

function handshake(req, sock) {
  const acc = crypto.createHash('sha1')
    .update(req.headers['sec-websocket-key']+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+acc+'\r\n\r\n');
}

const rooms={}, sockets=new Set();
const send=(s,o)=>{try{s.write(buildFrame(JSON.stringify(o)));}catch{}};

function onMsg(s, msg) {
  if(msg.type==='create-room'){
    rooms[msg.roomId]={host:s,guest:null,hostName:msg.name};
    s._r=msg.roomId;s._role='host';s._name=msg.name;
    send(s,{type:'room-created',roomId:msg.roomId});
    console.log(`[${msg.roomId}] შეიქმნა — "${msg.name}"`);
  } else if(msg.type==='join-room'){
    const room=rooms[msg.roomId];
    if(!room){send(s,{type:'error',msg:'ოთახი ვერ მოიძებნა'});return;}
    if(room.guest){send(s,{type:'error',msg:'ოთახი სავსეა'});return;}
    room.guest=s;s._r=msg.roomId;s._role='guest';s._name=msg.name;
    send(s,{type:'joined',roomId:msg.roomId,hostName:room.hostName});
    send(room.host,{type:'guest-joined',guestName:msg.name});
    console.log(`[${msg.roomId}] შეუერთდა — "${msg.name}"`);
  } else {
    const room=rooms[s._r]; if(!room) return;
    const t=s._role==='host'?room.guest:room.host;
    if(t) send(t,msg);
  }
}

function onClose(s){
  sockets.delete(s);
  if(!s._r||!rooms[s._r])return;
  const room=rooms[s._r];
  const other=s._role==='host'?room.guest:room.host;
  if(other) send(other,{type:'peer-left',name:s._name||'?'});
  if(s._role==='host') delete rooms[s._r];
  else room.guest=null;
}

const server=http.createServer((req,res)=>{
  const f=path.join(__dirname,'index.html');
  if(fs.existsSync(f)){res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'});res.end(fs.readFileSync(f));}
  else{res.writeHead(404);res.end('index.html not found — place it next to server.js');}
});

server.on('upgrade',(req,sock)=>{
  if(req.headers.upgrade!=='websocket'){sock.destroy();return;}
  handshake(req,sock);
  sock._r=null;sock._role=null;sock._name='';
  sockets.add(sock);
  let buf=Buffer.alloc(0);
  sock.on('data',chunk=>{
    buf=Buffer.concat([buf,chunk]);
    while(buf.length>=2){
      try{
        const f=parseFrame(buf);
        if(f.op===8){onClose(sock);sock.end();return;}
        if(f.op===1){try{onMsg(sock,JSON.parse(f.pay.toString()));}catch{}}
        else if(f.op===9){const p=Buffer.alloc(2);p[0]=0x8a;p[1]=0;sock.write(p);}
        buf=buf.slice(f.total);
      }catch{break;}
    }
  });
  sock.on('close',()=>onClose(sock));
  sock.on('error',()=>onClose(sock));
});

server.listen(PORT,'0.0.0.0',()=>{
  const ips=[];
  for(const n of Object.keys(os.networkInterfaces()))
    for(const i of os.networkInterfaces()[n])
      if(i.family==='IPv4'&&!i.internal) ips.push(i.address);
  console.log('\n╔═══════════════════════════════════════════╗');
  console.log('║   LocalMeet სერვერი გაშვებულია! ✓         ║');
  console.log('╠═══════════════════════════════════════════╣');
  console.log(`║   http://localhost:${PORT}                    ║`);
  ips.forEach(ip=>console.log(`║   http://${ip}:${PORT}`.padEnd(44)+'║'));
  console.log('╠═══════════════════════════════════════════╣');
  console.log('║   სხვა მოწყობილობებს IP გაუზიარეთ        ║');
  console.log('╚═══════════════════════════════════════════╝\n');
});
