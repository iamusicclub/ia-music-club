module.exports = async function handler(req,res){
if(req.method!=="GET")return res.status(405).json({error:"Method not allowed"});
const date=req.query.date;
if(typeof date!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(date)||new Date(date+"T12:00:00Z").getUTCDay()!==5)return res.status(400).json({error:"Friday date required"});
try{
const q='date:'+date+' AND (country:GB OR country:XW) AND primarytype:album AND status:official';
const url="https://musicbrainz.org/ws/2/release/?fmt=json&limit=100&query="+encodeURIComponent(q);
const response=await fetch(url,{headers:{"User-Agent":"IAMusicClub/1.0 (https://ia-music-club.com)","Accept":"application/json"},signal:AbortSignal.timeout(12000)});
if(!response.ok)throw Error("Upstream "+response.status);
const data=await response.json(),seen=new Set(),items=[];
for(const r of data.releases||[]){
if(r.date!==date)continue;
const id=r["release-group"]?.id||r.id;
const artist=(r["artist-credit"]||[]).map(c=>(c.name||c.artist?.name||"")+(c.joinphrase||"")).join("");
if(!artist||!r.title||seen.has(id))continue;
seen.add(id);items.push({id,artist,title:r["release-group"]?.title||r.title});
if(items.length>=60)break;
}
res.setHeader("Cache-Control","public, s-maxage=3600, stale-while-revalidate=86400");
return res.status(200).json({items});
}catch(e){return res.status(502).json({error:"Release catalogue unavailable"});}
};
