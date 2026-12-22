import {useEffect, useRef, useState} from "react";
import {doc, onSnapshot, runTransaction, serverTimestamp} from "firebase/firestore";
import {Video, VideoOff, Mic, MicOff, PhoneOff, Phone} from "lucide-react";
import {db} from "./firebase.js";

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
    const pc=new RTCPeerConnection({iceServers:[{urls:"stun:stun.l.google.com:19302"}]});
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
  const toggleCamera=()=>{const next=!camera;localRef.current?.getVideoTracks().forEach(t=>t.enabled=next);setCamera(next);};
  const incoming=Boolean(remote && remote.receiver===uid && !remote.answer && phase==="idle");
  const stranded=Boolean(remote&&!incoming&&phase==="idle");
  return {start,accept,end,phase,incoming,stranded,error,dismiss:()=>setError(""),busy:!ready||Boolean(remote)||phase!=="idle",local,other,mic,camera,toggleMic,toggleCamera};
}

function Preview({stream,muted=false,className}){
  const ref=useRef(null);
  useEffect(()=>{if(ref.current){ref.current.srcObject=stream||null;ref.current.play().catch(()=>{});}},[stream]);
  return <video ref={ref} autoPlay playsInline muted={muted} className={className}/>;
}
export function VideoCallDialog({call}){
  const show=call.incoming||call.stranded||call.phase!=="idle";
  if(!show&&!call.error)return null;
  if(!show)return <div className="zinger-call-error" role="alert">{call.error}<button onClick={call.dismiss}>OK</button></div>;
  const isVideo=call.phase==="connected"||call.phase==="connecting";
  return <div className="zinger-call-overlay" role="dialog" aria-modal="true" aria-label="Video call">
    <section className="zinger-call-card">
      <div className="zinger-call-icon"><Video size={30}/></div>
      <h2>{call.incoming?"Incoming video call":call.stranded?"Call already in progress":call.phase==="preparing"?"Preparing camera…":call.phase==="ringing"?"Calling…":call.phase==="connecting"?"Connecting…":"Video call"}</h2>
      {isVideo&&<div className="zinger-video-stage"><Preview stream={call.other} className="zinger-remote-video"/>{!call.other&&<span>Waiting for video…</span>}<Preview stream={call.local} muted className="zinger-local-video"/></div>}
      {!isVideo&&call.local&&<Preview stream={call.local} muted className="zinger-call-preview"/>}
      <div className="zinger-call-buttons">
        {call.incoming?<><button className="zinger-accept" onClick={call.accept}><Phone size={19}/> Accept</button><button className="zinger-end" onClick={call.end}><PhoneOff size={19}/> Decline</button></>:<>
          {call.local&&<><button onClick={call.toggleMic} aria-label={call.mic?"Mute microphone":"Unmute microphone"}>{call.mic?<Mic size={19}/>:<MicOff size={19}/>}</button><button onClick={call.toggleCamera} aria-label={call.camera?"Turn camera off":"Turn camera on"}>{call.camera?<Video size={19}/>:<VideoOff size={19}/>}</button></>}
          <button className="zinger-end" onClick={call.end}><PhoneOff size={19}/> {call.phase==="ringing"||call.phase==="preparing"?"Cancel":"End"}</button>
        </>}
      </div>
    </section>
  </div>;
}
