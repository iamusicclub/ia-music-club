import { useEffect, useState } from "react";
import { collection, onSnapshot } from "firebase/firestore";
import { db } from "./firebase";
import { fetchCoverUrl } from "./musicApi";

const names = {scott:"Scott",matt:"Matt",dave:"Dave",john:"John","scottcee01":"Scott","mattdhodges":"Matt","matthodges":"Matt","davews1621":"Dave","jfield1968":"John"};
const person = v => names[String(v || "").trim().toLowerCase().split("@")[0]] || "";
const date = v => v?.toDate?.() || (typeof v === "string" ? new Date(v) : null);
const key = v => { const d=date(v); return d && !isNaN(d) ? new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/London",year:"numeric",month:"2-digit",day:"2-digit"}).format(d) : ""; };
const average = a => a.length ? a.reduce((s,v)=>s+v,0)/a.length : null;
const fmt = n => n == null ? "—" : n.toFixed(1);
const spotify = a => "https://open.spotify.com/search/"+encodeURIComponent(a.artist+" "+a.title);
function Cover({album}) {
  const [url,setUrl]=useState(album.coverUrl || "");
  useEffect(()=>{let live=true;setUrl(album.coverUrl || "");if(!album.coverUrl) fetchCoverUrl(album.artist,album.title).then(v=>{if(live)setUrl(v)});return()=>{live=false};},[album.coverUrl,album.artist,album.title]);
  return <div className="club-cover">{url ? <img src={url} alt={album.title+" cover"} onError={()=>setUrl("")}/> : <span>33⅓</span>}</div>;
}
function useClubData(){
  const [albums,setAlbums]=useState(null),[ratings,setRatings]=useState(null),[error,setError]=useState("");
  useEffect(()=>{const fail=e=>setError(e.message);const a=onSnapshot(collection(db,"albums"),s=>setAlbums(s.docs.map(d=>({...d.data(),id:d.id}))),fail);const r=onSnapshot(collection(db,"ratings"),s=>setRatings(s.docs.map(d=>({...d.data(),id:d.id}))),fail);return()=>{a();r()};},[]);
  return {albums,ratings,error};
}
function ratingRows(albums,ratings){
  const map=new Map(albums.map(a=>[a.id,a]));
  return ratings.flatMap(r=>{const a=map.get(r.albumId);const raw=r.rating??r.score;const score=Number(raw)*(a?.source==="1001_albums"?2:1);const who=person(r.userEmail||r.user||r.userName||r.username||r.ratedBy);return a&&raw!=null&&raw!==""&&Number.isFinite(score)&&score>=0&&score<=10?[{...r,album:a,score,who}]:[];});
}
const mine=(r,user)=>r.userId===user.uid || (person(user.email)&&r.who===person(user.email));
export function ClubHome({user,todayKey,schedule,onNavigate,children}){
  const {albums,ratings,error}=useClubData();
  if(error)return <><p role="alert">{error}</p>{children}</>;
  if(!albums||!ratings)return <><p>Loading today's records…</p>{children}</>;
  const recent=albums.filter(a=>a.source!=="1001_albums"&&key(a.nominationDate)).sort((a,b)=>date(b.nominationDate)-date(a.nominationDate));
  const today=recent.find(a=>key(a.nominationDate)===todayKey);
  const featured=today||recent[0];
  const rows=ratingRows(albums,ratings);
  const rated=new Set(rows.filter(r=>mine(r,user)).map(r=>r.albumId));
  const pending=recent.filter(a=>!rated.has(a.id)).length;
  return <div className="club-home">
    <div className="club-kicker">THE DAILY RECORD · {todayKey}</div>
    <section className="club-hero">
      {featured&&<Cover album={featured}/>}
      <div><div className="club-kicker">{today?"TODAY’S RECORD":featured?"LATEST NOMINATION":"TODAY AT THE CLUB"}</div>
      <h2>{featured?.title||"A new record awaits"}</h2><p className="club-artist">{featured?.artist}</p>
      {featured&&<p>Nominated by {person(featured.nominatedBy)||"Club member"}</p>}
      <p>{schedule?.type==="NEW_MUSIC_FRIDAY"||schedule?.userEmail==="New Music Friday 🎧"?"New Music Friday":schedule? "Today's nominator: "+(person(schedule.userEmail)||schedule.userEmail):"No nomination scheduled today"}</p>
      <div className="club-actions">{featured&&<a href={spotify(featured)} target="_blank" rel="noreferrer">Find on Spotify ↗</a>}<button onClick={()=>document.getElementById("club-nominate")?.scrollIntoView({behavior:"smooth"})}>Nominate</button><button onClick={()=>onNavigate("library")}>Rate / browse records</button></div>{schedule?.links?.length>0&&<div className="club-actions">{schedule.links.map((url,i)=><a key={url} href={url} target="_blank" rel="noreferrer">{i===0?"Release calendar":"This week’s releases"} ↗</a>)}</div>}</div>
    </section>
    <div className="club-stats"><button onClick={()=>onNavigate("library")}><b>{pending}</b>Still to rate</button><div><b>{fmt(average(rows.filter(r=>featured&&r.albumId===featured.id).map(r=>r.score)))}</b>Featured album average</div><button onClick={()=>onNavigate("wrapped")}><b>2026 ↗</b>Your year in records</button></div>
    <h2>Recently nominated</h2><div className="club-grid">{recent.slice(0,6).map(a=><button className="club-record" key={a.id} onClick={()=>onNavigate("library")}><Cover album={a}/><strong>{a.title}</strong><span>{a.artist}</span><span>{fmt(average(rows.filter(r=>r.albumId===a.id).map(r=>r.score)))}/10</span></button>)}</div>
    <div id="club-nominate">{children}</div>
  </div>;
}
export function ClubWrapped({user}){
  const {albums,ratings,error}=useClubData();const [member,setMember]=useState("me");
  if(error)return <p role="alert">{error}</p>;
  if(!albums||!ratings)return <p>Loading your year…</p>;
  const yearAlbums=albums.filter(a=>key(a.source==="1001_albums"?a.generatedDate:a.nominationDate).startsWith("2026"));
  const ids=new Set(yearAlbums.map(a=>a.id));
  const rows=ratingRows(albums,ratings).filter(r=>ids.has(r.albumId));
  const selected=rows.filter(r=>member==="me"?mine(r,user):member==="club"||r.who===member);
  const groups=new Map();selected.forEach(r=>{if(!groups.has(r.albumId))groups.set(r.albumId,[]);groups.get(r.albumId).push(r.score);});
  const top=yearAlbums.filter(a=>groups.has(a.id)).map(a=>({...a,avg:average(groups.get(a.id)),count:groups.get(a.id).length})).filter(a=>member!=="club"||a.count>=3).sort((a,b)=>b.avg-a.avg||b.count-a.count||String(a.title||"").localeCompare(String(b.title||"")));
  const nominated=yearAlbums.filter(a=>a.source!=="1001_albums"&&(member==="club"||person(a.nominatedBy)===(member==="me"?person(user.email):member)));
  const myScores=new Map(selected.map(r=>[r.albumId,r.score]));
  const matches=["Scott","Matt","Dave","John"].filter(n=>n!==(member==="me"?person(user.email):member)).map(n=>{const common=rows.filter(r=>r.who===n&&myScores.has(r.albumId));return {n,count:common.length,agreement:average(common.map(r=>100-10*Math.abs(r.score-myScores.get(r.albumId))))};}).filter(x=>x.count>=5).sort((a,b)=>b.agreement-a.agreement);
  return <section className="club-wrapped"><div className="club-kicker">IA MUSIC CLUB PRESENTS · YEAR TO DATE</div><h2>2026<br/>Wrapped.</h2><label>Listening review <select value={member} onChange={e=>setMember(e.target.value)}><option value="me">My year</option><option value="club">Whole club</option>{["Scott","Matt","Dave","John"].map(n=><option key={n}>{n}</option>)}</select></label>
    <p>Albums nominated or generated in 2026, using ratings recorded to date. Archive scores are converted to /10.</p>
    <div className="club-stats"><div><b>{groups.size}</b>Albums rated</div><div><b>{fmt(average(selected.map(r=>r.score)))}</b>Average rating /10</div><div><b>{nominated.length}</b>Nominations</div><div><b>{selected.filter(r=>r.score===10).length}</b>Perfect scores</div></div>
    <h3>{member==="club"?"Club favourites (at least 3 ratings)":"Highest-rated records"}</h3>
    {!top.length&&<p>No qualifying ratings yet.</p>}
    {top[0]&&<div className="club-hero"><Cover album={top[0]}/><div><div className="club-kicker">TOP RECORD</div><h3>{top[0].title}</h3><p>{top[0].artist}</p><b>{fmt(top[0].avg)}/10</b></div></div>}
    <div className="club-grid">{top.slice(1,7).map(a=><div className="club-record" key={a.id}><Cover album={a}/><strong>{a.title}</strong><span>{a.artist}</span><span>{fmt(a.avg)}/10</span></div>)}</div>
    {member!=="club"&&<><h3>Closest musical match</h3>{matches.length?<><h3>{matches[0].n} · {Math.round(matches[0].agreement)}%</h3><p>{matches[0].count} shared albums. Agreement = 100% minus mean absolute rating difference × 10.</p></>:<p>At least five shared rated albums are needed.</p>}</>}
  </section>;
}
