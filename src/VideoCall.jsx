import {useEffect, useRef, useState, useLayoutEffect, useCallback} from "react";
import "./video-call-floating.css";
import {doc, onSnapshot, runTransaction, serverTimestamp} from "firebase/firestore";
import {Video, VideoOff, Mic, MicOff, PhoneOff, Phone, SwitchCamera} from "lucide-react";
import {db, auth} from "./firebase.js";

const RING_MS=90000, ACTIVE_MS=4*60*60*1000;
const expired=d=>Date.now()-(d?.updatedAt?.toMillis?.()||Date.now())>(d?.answer?ACTIVE_MS:RING_MS);
const signalRef=()=>doc(db,"videoCall","current");
const desc=d=>({type:d.type,sdp:d.sdp});
async function removeCall(id){
  if(!id || !db)return;
  await runTransaction(db,async tx=>{
    const ref=signalRef(), s=await tx.get(ref);
    if(s.data()?.id===id)tx.delete(ref);
  });
}
async function gather(pc,description){
  await pc.setLocalDescription(description);
  if(pc.iceGatheringState!=="complete")await new Promise(resolve=>{
    const done=()=>{clearTimeout(timer);pc.removeEventListener("icegatheringstatechange",check);resolve();};
    const check=()=>{if(pc.iceGatheringState==="complete"||pc.signalingState==="closed")done();};
    const timer=setTimeout(done,10000);
    pc.addEventListener("icegatheringstatechange",check);check();
  });
  if(!pc.localDescription)throw Error("Call cancelled");
  return desc(pc.localDescription);
}

export function useVideoCall(session,peerUid){
  const uid=session?.uid;
  const [remote,setRemote]=useState(null), [ready,setReady]=useState(false);
  const [phase,setPhase]=useState("idle"), [error,setError]=useState("");
  const [local,setLocal]=useState(null), [other,setOther]=useState(null);
  const [mic,setMic]=useState(true), [camera,setCamera]=useState(true);
  const active=useRef(null), pcRef=useRef(null), localRef=useRef(null), generation=useRef(0), applying=useRef(false), disconnectTimer=useRef(null);
  const clearMedia=()=>{
    generation.current++;
    clearTimeout(disconnectTimer.current);
    if(pcRef.current){pcRef.current.onconnectionstatechange=null;pcRef.current.ontrack=null;pcRef.current.close();}
    pcRef.current=null;
    localRef.current?.getTracks().forEach(t=>t.stop());localRef.current=null;
    active.current=null;applying.current=false;
    setLocal(null);setOther(null);setMic(true);setCamera(true);setPhase("idle");
  };
  const end=async ()=>{
    const id=active.current || remote?.id;
    clearMedia();
    try{await removeCall(id);}catch{setError("Could not close the remote call. It will expire.");}
  };
  const fail=async (message,id=active.current)=>{
    clearMedia();setError(message);
    try{await removeCall(id);}catch{}
  };
  useEffect(()=>{
    if(!uid||!db){setRemote(null);setReady(false);return;}
    const unsub=onSnapshot(signalRef(),{includeMetadataChanges:true},snap=>{
      if(snap.metadata.fromCache||snap.metadata.hasPendingWrites)return;
      const data=snap.data()||null;
      setReady(true);
      setRemote(data && !expired(data) ? data : null);
      if(active.current && (!data || data.id!==active.current || expired(data))){
        // An optimistic local offer may be in flight, so only act on a published one.
        if(pcRef.current?.published){clearMedia();setError("Call ended.");}
      }
    },()=>{setReady(false);setError("Video calling unavailable. Check Firestore rules.");});
    return ()=>{unsub();const id=active.current;clearMedia();setRemote(null);setReady(false);if(id)removeCall(id).catch(()=>{});};
  },[uid]);
  useEffect(()=>{
    if(!remote)return;
    const until=(remote.updatedAt?.toMillis?.()||Date.now())+(remote.answer?ACTIVE_MS:RING_MS)-Date.now();
    const timer=setTimeout(()=>{
      if(active.current===remote.id)fail("Call timed out.",remote.id);
      else {setRemote(null);removeCall(remote.id).catch(()=>{});}
    },Math.max(0,until));
    return ()=>clearTimeout(timer);
  },[remote]);
  const makePeer=async (token)=>{
    if(!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection)throw Error("Video calling needs HTTPS and a supported browser.");
    const stream=await navigator.mediaDevices.getUserMedia({audio:true,video:{facingMode:"user"}});
    if(token!==generation.current){stream.getTracks().forEach(t=>t.stop());throw Error("Call cancelled");}
    localRef.current=stream;setLocal(stream);setMic(true);setCamera(true);
    const idToken = await auth.currentUser.getIdToken();

const turnResponse = await fetch(
  "https://calm-block-0add.socialmatrics360.workers.dev",
  {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${idToken}`,
      "Content-Type": "application/json"
    }
  }
);

if (!turnResponse.ok) {
  throw new Error("TURN server unavailable: " + turnResponse.status);
}

const turnData = await turnResponse.json();

if (!Array.isArray(turnData.iceServers)) {
  throw new Error("Invalid TURN configuration");
}

if (token !== generation.current) {
  throw new Error("Call cancelled");
}

const pc = new RTCPeerConnection({
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    ...turnData.iceServers
  ],
  iceTransportPolicy: "all"
});
    pcRef.current=pc;
    stream.getTracks().forEach(track=>pc.addTrack(track,stream));
    pc.ontrack=e=>{if(pcRef.current===pc)setOther(e.streams[0]||new MediaStream([e.track]));};
    pc.onconnectionstatechange=()=>{
      if(pcRef.current!==pc)return;
      if(pc.connectionState==="connected"){clearTimeout(disconnectTimer.current);setPhase("connected");}
      else if(pc.connectionState==="failed")fail("Connection failed. Try another network.");
      else if(pc.connectionState==="disconnected"){
        clearTimeout(disconnectTimer.current);
        disconnectTimer.current=setTimeout(()=>{if(pcRef.current===pc&&pc.connectionState!=="connected")fail("Call disconnected.");},12000);
      }
    };
    return pc;
  };
  const start=async ()=>{
    if(!uid||!ready||remote||active.current||phase!=="idle")return;
    setError("");setPhase("preparing");
    const id=crypto.randomUUID(), token=++generation.current;
    active.current=id;
    try{
      const pc=await makePeer(token);
      const offer=await gather(pc,await pc.createOffer());
      if(token!==generation.current)return;
      await runTransaction(db,async tx=>{
        const ref=signalRef(),snap=await tx.get(ref);
        if(token!==generation.current)throw Error("Call cancelled");
        if(snap.exists()&&!expired(snap.data()))throw Error("Another call is already active.");
        tx.set(ref,{id,caller:uid,receiver:peerUid,offer,updatedAt:serverTimestamp()});
      });
      if(token!==generation.current){await removeCall(id);return;}
      pc.published=true;setPhase(p=>p==="connected"?p:"ringing");
    }catch(e){if(token===generation.current)await fail(e.name==="NotAllowedError"?"Camera or microphone permission denied.":e.message);}
  };
  const accept=async ()=>{
    if(!remote||remote.receiver!==uid||remote.answer||active.current)return;
    const call=remote,token=++generation.current;
    active.current=call.id;setError("");setPhase("preparing");
    try{
      const pc=await makePeer(token);
      await pc.setRemoteDescription(call.offer);
      const answer=await gather(pc,await pc.createAnswer());
      if(token!==generation.current)return;
      await runTransaction(db,async tx=>{
        const ref=signalRef(),s=await tx.get(ref),d=s.data();
        if(token!==generation.current||d?.id!==call.id||d.answer||expired(d))throw Error("Call is no longer available.");
        tx.update(ref,{answer,updatedAt:serverTimestamp()});
      });
      if(token!==generation.current){await removeCall(call.id);return;}
      pc.published=true;setPhase(p=>p==="connected"?p:"connecting");
    }catch(e){if(token===generation.current)await fail(e.name==="NotAllowedError"?"Camera or microphone permission denied.":e.message);}
  };
  useEffect(()=>{
    const pc=pcRef.current;
    if(!remote?.answer||remote.caller!==uid||active.current!==remote.id||!pc||applying.current||pc.remoteDescription)return;
    applying.current=true;
    setPhase("connecting");
    pc.setRemoteDescription(remote.answer).catch(()=>{if(pcRef.current===pc)fail("Unable to connect the call.");});
  },[remote,uid]);
  useEffect(()=>{
    if(phase!=="connecting")return;
    const t=setTimeout(()=>fail("Video connection timed out. Try another network."),30000);
    return ()=>clearTimeout(t);
  },[phase]);
  const toggleMic=()=>{const next=!mic;localRef.current?.getAudioTracks().forEach(t=>t.enabled=next);setMic(next);};
  const [flipping,setFlipping]=useState(false);
  const [flipNotice,setFlipNotice]=useState("");

  const flipCamera=async ()=>{
    if(flipping || !pcRef.current || !localRef.current) return;

    const pc=pcRef.current;
    const stream=localRef.current;
    const old=stream.getVideoTracks()[0];
    const sender=pc.getSenders().find(s=>s.track?.kind==="video");

    if(!old || !sender)return;

    const current=old.getSettings().facingMode || "user";
    const target=current==="user"?"environment":"user";
    const enabled=old.enabled;
    let next=null;

    setFlipping(true);
    setFlipNotice("");

    const replace=async facing=>{
      const media=await navigator.mediaDevices.getUserMedia({
        audio:false,
        video:{facingMode:{exact:facing}}
      });

      next=media.getVideoTracks()[0];

      if(pcRef.current!==pc){
        next.stop();
        return;
      }

      next.enabled=enabled;
      await sender.replaceTrack(next);
      old.stop();

      const updated=new MediaStream([
        ...stream.getAudioTracks(),next
      ]);

      localRef.current=updated;
      setLocal(updated);
      next=null;
    };

    try {
      try {
        await replace(target);
      } catch(e) {
        next?.stop();
        next=null;

        if(pcRef.current!==pc)return;

        if(["NotReadableError","AbortError"].includes(e.name)){
          old.stop();
          await replace(target);
        }else{
          throw e;
        }
      }
    } catch {
      next?.stop();

      if(pcRef.current===pc && old.readyState==="ended"){
        try{
          await replace(current);
        }catch{
          next?.stop();
          setCamera(false);
        }
      }

      if(pcRef.current===pc){
        setFlipNotice("Camera switch unavailable");
      }
    } finally {
      setFlipping(false);
    }
  };

  const toggleCamera=()=>{const next=!camera;localRef.current?.getVideoTracks().forEach(t=>t.enabled=next);setCamera(next);};
  const incoming=Boolean(remote && remote.receiver===uid && !remote.answer && phase==="idle");
  const stranded=Boolean(remote&&!incoming&&phase==="idle");
  return {start,accept,end,phase,incoming,stranded,error,dismiss:()=>setError(""),busy:!ready||Boolean(remote)||phase!=="idle",local,other,mic,camera,toggleMic,toggleCamera,flipCamera,flipping,flipNotice};
}

function Preview({stream,muted=false,className,style}){
  const ref=useRef(null);
  useEffect(()=>{if(ref.current){ref.current.srcObject=stream||null;ref.current.play().catch(()=>{});}},[stream]);
  return <video ref={ref} autoPlay playsInline muted={muted} className={className} style={style}/>;
}
function FloatingCall({call}){
  const panel=useRef(null), drag=useRef(null);
  const [position,setPosition]=useState({x:12,y:12});
  const [viewportHeight,setViewportHeight]=useState(()=>window.visualViewport?.height||window.innerHeight);
  const clamp=useCallback((x,y)=>{
    const vv=window.visualViewport;
    const left=vv?.offsetLeft||0, top=vv?.offsetTop||0;
    const width=vv?.width||window.innerWidth,height=vv?.height||window.innerHeight;
    const w=panel.current?.offsetWidth||180,h=panel.current?.offsetHeight||210;
    const minX=left+8,minY=top+8;
    return {
      x:Math.max(minX,Math.min(x,Math.max(minX,left+width-w-8))),
      y:Math.max(minY,Math.min(y,Math.max(minY,top+height-h-8)))
    };
  },[]);
  useLayoutEffect(()=>{
    const resize=()=>{
      setViewportHeight(window.visualViewport?.height||window.innerHeight);
      setPosition(p=>clamp(p.x,p.y));
    };
    resize();
    const vv=window.visualViewport;
    window.addEventListener("resize",resize);
    vv?.addEventListener("resize",resize);
    vv?.addEventListener("scroll",resize);
    const observer=typeof ResizeObserver!=="undefined"?new ResizeObserver(()=>setPosition(p=>{
      const n=clamp(p.x,p.y);
      return n.x===p.x&&n.y===p.y?p:n;
    })):null;
    if(panel.current)observer?.observe(panel.current);
    return ()=>{
      window.removeEventListener("resize",resize);
      vv?.removeEventListener("resize",resize);
      vv?.removeEventListener("scroll",resize);
      observer?.disconnect();
    };
  },[clamp]);
  const begin=e=>{
    if(e.button!==0||!e.isPrimary)return;
    const rect=panel.current.getBoundingClientRect();
    drag.current={id:e.pointerId,dx:e.clientX-rect.left,dy:e.clientY-rect.top};
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  const move=e=>{
    if(drag.current?.id!==e.pointerId)return;
    // Coordinates from a pointer and a fixed panel are both viewport-relative.
    setPosition(clamp(e.clientX-drag.current.dx,e.clientY-drag.current.dy));
  };
  const stop=e=>{if(drag.current?.id===e.pointerId)drag.current=null;};
  const moveWithKeys=e=>{
    const delta={ArrowLeft:[-20,0],ArrowRight:[20,0],ArrowUp:[0,-20],ArrowDown:[0,20]}[e.key];
    if(!delta)return;
    e.preventDefault();
    setPosition(p=>clamp(p.x+delta[0],p.y+delta[1]));
  };
  return <section ref={panel} className="zinger-floating-call"
    style={{left:position.x,top:position.y,"--floating-video-max":Math.max(50,viewportHeight-104)+"px"}}
    role="region" aria-label="Floating video call">
    <div className="zinger-floating-handle" role="button" tabIndex={0}
      aria-label="Move video window with drag or arrow keys"
      title="Drag to move" onPointerDown={begin} onPointerMove={move}
      onPointerUp={stop} onPointerCancel={stop} onLostPointerCapture={stop} onKeyDown={moveWithKeys}>
      <span className="zinger-floating-status"><span className="zinger-floating-dot"/>{call.phase==="connecting"?"Connecting…":"Video call"}</span>
      <span className="zinger-floating-grip" aria-hidden="true">⠿</span>
    </div>
    <div className="zinger-floating-stage">
      <Preview stream={call.other} className="zinger-floating-remote"/>
      {!call.other&&<span className="zinger-floating-wait">Waiting for video…</span>}
      <div className="zinger-floating-self">
        <Preview stream={call.local} muted className="zinger-floating-local"/>
        {!call.camera&&<VideoOff size={15} className="zinger-floating-camera-off"/>}
      </div>
    </div>
    <div className="zinger-floating-controls">
      <button type="button" className={!call.mic?"off":""} onClick={call.toggleMic}
        aria-label={call.mic?"Mute microphone":"Unmute microphone"} title={call.mic?"Mute microphone":"Unmute microphone"}>
        {call.mic?<Mic size={17}/>:<MicOff size={17}/>}
      </button>
      <button type="button" className={!call.camera?"off":""} onClick={call.toggleCamera}
        aria-label={call.camera?"Turn camera off":"Turn camera on"} title={call.camera?"Turn camera off":"Turn camera on"}>
        {call.camera?<Video size={17}/>:<VideoOff size={17}/>}
      </button>
      <button type="button" className="end" onClick={call.end} aria-label="End call" title="End call"><PhoneOff size={17}/></button>
    </div>
  </section>;
}
export function VideoCallDialog({call}) {

  const show = call.incoming || call.stranded || call.phase !== "idle";

  if (!show && !call.error) return null;

  if (!show) return (
    <div className="zinger-call-error">
      {call.error}
      <button onClick={call.dismiss}>OK</button>
    </div>
  );

  const videoStyle = {
    position:"absolute",
    inset:0,
    width:"100%",
    height:"100%",
    objectFit:"cover",
    display:"block"
  };

  const btnStyle = {
    width:27,
    height:27,
    display:"grid",
    placeItems:"center",
    background:"#0008",
    color:"#fff",
    border:0,
    borderRadius:"50%",
    padding:0
  };

  if (["connected","connecting"].includes(call.phase)) {
    return (
      <div style={{
        position:"fixed",
        top:8,
        left:8,
        width:"clamp(145px,38vw,190px)",
        aspectRatio:"4/3",
        borderRadius:10,
        overflow:"hidden",
        zIndex:9999,
        background:"#111",
        boxShadow:"0 4px 15px #0005"
      }}>

        <Preview
          stream={call.other}
          style={videoStyle}
        />

        <div style={{
          position:"absolute",
          top:5,
          right:5,
          width:"26%",
          aspectRatio:"3/4",
          borderRadius:5,
          overflow:"hidden"
        }}>
          <Preview
            stream={call.local}
            muted
            style={{
              ...videoStyle,
              transform:
                call.local?.getVideoTracks()[0]?.getSettings().facingMode === "environment"
                  ? "none"
                  : "scaleX(-1)"
            }}
          />
        </div>

        {call.flipNotice && (
          <div style={{
            position:"absolute",
            top:5,
            left:5,
            fontSize:10,
            color:"#fff",
            background:"#0009",
            borderRadius:4,
            padding:3
          }}>
            {call.flipNotice}
          </div>
        )}

        <div style={{
          position:"absolute",
          bottom:5,
          left:0,
          right:0,
          display:"flex",
          justifyContent:"center",
          gap:5
        }}>

          <button aria-label="Mute microphone"
            style={btnStyle} onClick={call.toggleMic}>
            {call.mic?<Mic size={14}/>:<MicOff size={14}/>}
          </button>

          <button aria-label="Toggle camera"
            style={btnStyle} onClick={call.toggleCamera}
            disabled={call.flipping}>
            {call.camera?<Video size={14}/>:<VideoOff size={14}/>}
          </button>

          <button aria-label="Flip camera"
            style={btnStyle} onClick={call.flipCamera}
            disabled={call.flipping}>
            <SwitchCamera size={14}/>
          </button>

          <button aria-label="End call"
            style={{...btnStyle,background:"#ef4444"}}
            onClick={call.end}>
            <PhoneOff size={14}/>
          </button>

        </div>
      </div>
    );
  }

  return (
    <div className="zinger-call-overlay">
      <section className="zinger-call-card">
        <div className="zinger-call-icon">
          <Video size={30}/>
        </div>

        <h2>
          {call.incoming?"Incoming video call":"Calling..."}
        </h2>

        <div className="zinger-call-buttons">
          {call.incoming && (
            <button className="zinger-accept" onClick={call.accept}>
              Accept
            </button>
          )}

          <button className="zinger-end" onClick={call.end}>
            {call.incoming?"Decline":"Cancel"}
          </button>
        </div>
      </section>
    </div>
  );
}