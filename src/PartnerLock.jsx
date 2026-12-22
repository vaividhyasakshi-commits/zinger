import {useEffect,useRef,useState} from "react";
import {Terminal,LockKeyhole,ShieldCheck} from "lucide-react";

// A browser-side privacy lock, not a substitute for backend authorization.
const SALT = "02dcc146a8f49242f45eda54cfa227d7";
const VERIFIER = "f254b5c59c5dbd15e32223e5e3fb70c42f2834938c0e94cae01c82cb71659bc6";
const ITERATIONS = 210000;
const bytes = hex=>new Uint8Array(hex.match(/../g).map(x=>parseInt(x,16)));
async function verifyPasscode(pin){
  const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(pin),"PBKDF2",false,["deriveBits"]);
  const digest=await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt:bytes(SALT),iterations:ITERATIONS},key,256);
  const actual=new Uint8Array(digest), expected=bytes(VERIFIER);
  return actual.reduce((diff,n,i)=>diff|(n^expected[i]),0)===0;
}
function readAttempts(key){
  try{return JSON.parse(localStorage.getItem(key)||"{}")||{};}catch{return {};}
}
function storeAttempts(key,attempts){try{localStorage.setItem(key,JSON.stringify(attempts));}catch{}}

export default function PartnerLock({uid,getGeneration,onUnlock,onLogout}){
  const key="zinger-access-attempts:"+uid;
  const [pin,setPin]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState("");
  const [attempts,setAttempts]=useState(()=>readAttempts(key));
  const [now,setNow]=useState(Date.now());
  const input=useRef(null), submitting=useRef(false);
  const wait=Math.max(0,Math.ceil(((attempts.until||0)-now)/1000));
  useEffect(()=>{
    const timer=setInterval(()=>setNow(Date.now()),1000);
    const clear=()=>{if(document.visibilityState!=="visible"){setPin("");setError("");}};
    document.addEventListener("visibilitychange",clear);
    return ()=>{clearInterval(timer);document.removeEventListener("visibilitychange",clear);};
  },[]);
  const submit=async e=>{
    e.preventDefault();
    if(submitting.current||wait>0||!/^[0-9]{6}$/.test(pin))return;
    const generation=getGeneration();
    submitting.current=true;setBusy(true);setError("");
    try{
      const correct=await verifyPasscode(pin);
      setPin("");
      if(getGeneration()!==generation||document.visibilityState!=="visible")return;
      if(correct){
        storeAttempts(key,{});setAttempts({});
        onUnlock(uid,generation);
      }else{
        const count=(attempts.until&&attempts.until<=Date.now()?0:(attempts.count||0))+1;
        const next=count>=5?{count:0,until:Date.now()+30000}:{count};
        storeAttempts(key,next);setAttempts(next);setNow(Date.now());
        setError(count>=5?"Too many attempts. Please wait.":"Incorrect access passcode.");
      }
    }catch{setPin("");setError("Secure verification unavailable. Open this site over HTTPS.");}
    finally{submitting.current=false;setBusy(false);}
  };
  return <main className="login-page zinger-access-page">
    <div className="login-grid"/>
    <section className="login-card zinger-access-card">
      <div className="login-logo"><Terminal size={24}/><span>Z<span className="green">/</span>WEB.D</span></div>
      <span className="login-overline">WORKSPACE ACCESS</span>
      <h1>Access verification<span className="green">.</span></h1>
      <p>Enter the access passcode to continue.</p>
      <form onSubmit={submit}>
        <label>ACCESS PASSCODE
          <input ref={input} className="zinger-passcode" type="password" inputMode="numeric" autoComplete="off" maxLength={6}
            aria-label="Six digit access passcode" placeholder="••••••" value={pin}
            onChange={e=>{setPin(e.target.value.replace(/[^0-9]/g,"").slice(0,6));setError("");}}
            disabled={busy||wait>0} required/>
        </label>
        {(error||wait>0)&&<div className="login-error" role="alert">{wait>0?"Try again in "+wait+"s.":error}</div>}
        <button className="login-btn" type="submit" disabled={busy||pin.length!==6||wait>0}><LockKeyhole size={16}/>{busy?"VERIFYING...":"VERIFY ACCESS"}<span>↗</span></button>
      </form>
      <div className="login-foot"><ShieldCheck size={15}/> SESSION LOCKED <button className="zinger-access-signout" type="button" onClick={onLogout}>Sign out</button></div>
    </section>
  </main>;
}
