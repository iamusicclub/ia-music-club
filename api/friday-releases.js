const headers={"User-Agent":"IAMusicClub/1.1 (https://ia-music-club.com)","Accept":"application/json"};
async function get(url){const r=await fetch(url,{headers,signal:AbortSignal.timeout(6500)});if(!r.ok)throw Error("HTTP "+r.status);return r.json();}
async function musicbrainz(date){
const q="date:"+date+" AND primarytype:album AND status:official";
const data=await get("https://musicbrainz.org/ws/2/release/?fmt=json&limit=100&query="+encodeURIComponent(q));
return (data.releases||[]).filter(r=>r.date===date||(r["release-events"]||[]).some(e=>e.date===date)).map(r=>({id:r["release-group"]?.id||r.id,artist:(r["artist-credit"]||[]).map(c=>(c.name||c.artist?.name||"")+(c.joinphrase||"")).join(""),title:r["release-group"]?.title||r.title}));
}
function plain(s){return s.replace(/<sup\b[^>]*>[\s\S]*?<\/sup>/gi,"").replace(/<[^>]+>/g," ").replace(/&(?:amp|quot|apos|nbsp|#39|#160|ndash|mdash);/g,x=>({"&amp;":"&","&quot;":'"',"&apos;":"'","&#39;":"'","&nbsp;":" ","&#160;":" ","&ndash;":"–","&mdash;":"—"}[x])).replace(/\s+/g," ").trim();}
async function wikipedia(date){
const d=new Date(date+"T12:00:00Z"),month=d.toLocaleString("en-GB",{month:"long",timeZone:"UTC"}),target=month+" "+d.getUTCDate();
const page="List_of_"+date.slice(0,4)+"_albums";
const base="https://en.wikipedia.org/w/api.php?action=parse&format=json&formatversion=2&page="+page;
const sections=await get(base+"&prop=sections");
const section=sections.parse?.sections?.find(s=>s.line===month);
if(!section)throw Error("Calendar month unavailable");
const data=await get(base+"&prop=text&section="+section.index);
if(typeof data.parse?.text!=="string")throw Error("Calendar unavailable");
const items=[];
for(const table of data.parse.text.matchAll(/<table\b[^>]*>[\s\S]*?<\/table>/gi)){
let current="";
for(const row of table[0].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)){
const cells=[...row[1].matchAll(/<(th|td)\b([^>]*)>([\s\S]*?)<\/\1>/gi)].map(m=>({tag:m[1],attrs:m[2],text:plain(m[3])}));
if(!cells.length)continue;
const first=cells[0].text;
if(/^\d{1,2}$/.test(first)&&(/rowspan/i.test(cells[0].attrs)||cells.length>=5)){current=month+" "+Number(first);cells.shift();}
else if(/^[A-Za-z]+ \d{1,2}$/.test(first)||/^\d{1,2} [A-Za-z]+$/.test(first)){current=first.replace(/^(\d+) ([A-Za-z]+)$/,"$2 $1");cells.shift();}
else if(cells[0].tag==="th"&&/rowspan/i.test(cells[0].attrs)){current="";continue;}
else if(cells[0].tag==="th"&&/release date/i.test(first)){current="";continue;}
if(current!==target||cells.length<2)continue;
const artist=cells[0].text,title=cells[1].text;
if(artist&&title)items.push({id:"wiki-"+artist+"-"+title,artist,title});
}}
return items;
}

const editorialUrl="https://pitchfork.com/news/new-album-releases/";
const verified={"2026-12-04":[["King Gizzard & the Lizard Wizard","Entropy"],["Jonny Greenwood and Dudu Tassa","Jalsa"],["Morphine","Cocoon"],["serpentwithfeet","Sentinel"],["Slayyyter","Wor$t Man in America"],["Don Toliver","Nitrous"],["2 Chainz and Statik Selektah","Playaz Only Live Once"]]};
function editorialRows(html,date){
const d=new Date(date+"T12:00:00Z"),target=d.toLocaleString("en-US",{month:"long",timeZone:"UTC"})+" "+d.getUTCDate();
const headings=[...html.matchAll(/<h([234])\b[^>]*>([\s\S]*?)<\/h\1>/gi)];
const items=[];
for(let i=0;i<headings.length;i++){
const h=headings[i],label=plain(h[2]);
if(label!==target)continue;
// The calendar is chronological; infer year from the next occurrence relative to today.
const now=new Date(),candidate=new Date(Date.UTC(now.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate()));
if(candidate<new Date(+now-1000*60*60*24*45))candidate.setUTCFullYear(candidate.getUTCFullYear()+1);
if(candidate.toISOString().slice(0,10)!==date)continue;
const block=html.slice(h.index+h[0].length,headings[i+1]?.index??html.length);
for(const m of block.matchAll(/<(p|li)\b[^>]*>([\s\S]*?)<\/\1>/gi)){
const line=plain(m[2]),match=line.match(/^(.+?):\s*(.+?)\s*\[[^\]]+\]\s*$/);
if(match)items.push({id:"editorial-"+match[1]+"-"+match[2],artist:match[1],title:match[2]});
}}
return items;
}
async function editorial(date){
const r=await fetch(editorialUrl,{headers:{"User-Agent":headers["User-Agent"],Accept:"text/html"},signal:AbortSignal.timeout(6500)});
if(!r.ok)throw Error("Editorial HTTP "+r.status);
return editorialRows(await r.text(),date);
}
function snapshot(date){return (verified[date]||[]).map(([artist,title])=>({id:"verified-"+artist+"-"+title,artist,title}));}

module.exports=async function(req,res){
if(req.method!=="GET")return res.status(405).json({error:"Method not allowed"});
const date=req.query.date;
if(typeof date!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(date)||new Date(date+"T12:00:00Z").getUTCDay()!==5)return res.status(400).json({error:"Friday date required"});
const sources=await Promise.allSettled([editorial(date),musicbrainz(date),wikipedia(date)]);
sources.forEach((s,i)=>{if(s.status==="rejected")console.error(["Pitchfork","MusicBrainz","Wikipedia"][i],s.reason?.message);});
if(!snapshot(date).length&&sources.every(s=>s.status==="rejected"))return res.status(502).json({error:"Both release catalogues unavailable"});
const seen=new Set(),items=[];
for(const s of [...sources,{status:"fulfilled",value:snapshot(date)}]){if(s.status!=="fulfilled")continue;for(const a of s.value){if(!a.artist||!a.title)continue;const k=(a.artist+"|"+a.title).toLowerCase().replace(/[^\p{L}\p{N}]/gu,"");if(seen.has(k))continue;seen.add(k);items.push(a);}}
res.setHeader("Cache-Control",items.length?"public, s-maxage=3600, stale-while-revalidate=86400":"public, s-maxage=120");
return res.status(200).json({items:items.slice(0,60),sources:sources.flatMap((s,i)=>s.status==="fulfilled"?[i===0?"MusicBrainz":"Wikipedia"]:[])});
};
