// Only destination metadata leaves the private NetLog. Never export headers, queries or bodies.
const assert=require('assert'),fs=require('fs');
function allowedGallery(product){
 const sources=[];for(const value of Object.values(product.extensionsGallery||{}))if(typeof value==='string'&&/^https:\/\//.test(value)){
  const url=new URL(value);sources.push({origin:url.origin,path:url.pathname,exact:/control/i.test(value)||url.hostname==='raw.githubusercontent.com'});
 }
 return sources;
}
function summarize(value,product){
 assert(value&&Array.isArray(value.events)&&value.events.length>0&&value.events.length<=250000,'bounded actual Chromium NetLog events required');
 const destinations=new Map(),dns=new Set(),allowed=allowedGallery(product),unexpected=[];
 const trusted=url=>{try{const u=new URL(url);return allowed.some(a=>u.origin===a.origin&&(!a.exact||u.pathname===a.path));}catch{return false;}};
 // Trust exact HTTPS asset redirects only when the same observed request began at the configured gallery.
 const galleryRequests=new Set(value.events.filter(e=>e.source?.id&&typeof e.params?.url==='string'&&trusted(e.params.url)).map(e=>e.source.id));
 const redirects=[...new Set(value.events.filter(e=>galleryRequests.has(e.source?.id)&&typeof e.params?.location==='string'&&/^https:\/\//.test(e.params.location)).map(e=>{const u=new URL(e.params.location);return u.origin+u.pathname;}))];
 const redirectHosts=new Set(redirects.map(url=>new URL(url).hostname));
 const inspect=(item,depth=0)=>{
  if(!item||typeof item!=='object'||depth>6)return;
  for(const [key,val]of Object.entries(item)){
   if(['url','origin','location','request_url'].includes(key)&&typeof val==='string'&&/^https?:\/\//i.test(val)){
    const u=new URL(val),destination={origin:u.origin,path:u.pathname};
    const id=destination.origin+destination.path;destinations.set(id,{...destination,count:(destinations.get(id)?.count||0)+1});
    const loopback=['127.0.0.1','[::1]','localhost'].includes(u.hostname);
    if(!loopback&&!trusted(val)&&!redirects.includes(id))unexpected.push(destination);
   }else if(['host','hostname','host_and_port'].includes(key)&&typeof val==='string'&&/^[a-z0-9.-]+(?::[0-9]+)?$/i.test(val)){
    const hostname=val.replace(/:[0-9]+$/,'').toLowerCase();dns.add(hostname);
    if(!['127.0.0.1','localhost'].includes(hostname)&&!allowed.some(a=>new URL(a.origin).hostname===hostname)&&!redirectHosts.has(hostname))unexpected.push({hostname});
   }else if(val&&typeof val==='object')inspect(val,depth+1);
  }
 };
 for(const event of value.events)inspect(event.params);
 assert(destinations.size>0,'empty destination observation is not a network qualification');
 return{scope:'Chromium network-service lifecycle requests; does not observe Node/libc traffic outside Chromium',events:value.events.length,destinations:[...destinations.values()].sort((a,b)=>(a.origin+a.path).localeCompare(b.origin+b.path)),dnsHosts:[...dns].sort(),unexpected:[...new Map(unexpected.map(x=>[x.hostname||x.origin+x.path,x])).values()],allowedGallery:allowed,observedGalleryRedirects:redirects};
}
function load(file){const stat=fs.lstatSync(file);assert(stat.isFile()&&!stat.isSymbolicLink()&&stat.nlink===1&&stat.size>0&&stat.size<=32*1024*1024,'bounded regular private NetLog required');return JSON.parse(fs.readFileSync(file,'utf8'));}
function read(file,product){return summarize(load(file),product);}
// Which hostnames Chromium actually reached at each remote IP: NetLog sources joined through
// their source dependencies (request -> connect job -> socket). Used to name OS-level flows.
function addressHosts(value){
 const parent=new Map(),find=x=>{while(parent.has(x)&&parent.get(x)!==x){parent.set(x,parent.get(parent.get(x))??parent.get(x));x=parent.get(x);}return x;},join=(a,b)=>{if(!parent.has(a))parent.set(a,a);if(!parent.has(b))parent.set(b,b);const ra=find(a),rb=find(b);if(ra!==rb)parent.set(ra,rb);};
 const hosts=new Map(),ips=new Map(),add=(map,id,v)=>(map.get(id)||map.set(id,new Set()).get(id)).add(v);
 const endpoint=/^\[?([0-9a-f:.]+?)\]?:[0-9]+$/i;
 const visit=(id,item,depth=0)=>{
  if(!item||typeof item!=='object'||depth>6)return;
  for(const [key,val]of Object.entries(item)){
   if(key==='source_dependency'&&Number.isInteger(val?.id))join(id,val.id);
   else if(typeof val==='string'){
    if(['url','origin','location','request_url'].includes(key)&&/^https?:\/\//i.test(val)){try{add(hosts,id,new URL(val).hostname.replace(/^\[|\]$/g,'').toLowerCase());}catch{}}
    else if(['host','hostname','host_and_port'].includes(key)&&/^[a-z0-9.-]+(?::[0-9]+)?$/i.test(val))add(hosts,id,val.replace(/:[0-9]+$/,'').toLowerCase());
    else{const m=endpoint.exec(val);if(m&&(m[1].includes('.')||m[1].includes(':')))add(ips,id,m[1].toLowerCase());}
   }else if(Array.isArray(val)){for(const v of val){if(typeof v==='string'){const m=endpoint.exec(v);if(m)add(ips,id,m[1].toLowerCase());else if(/^[0-9a-f:.]+$/i.test(v)&&/[.:]/.test(v))add(ips,id,v.toLowerCase());}else visit(id,v,depth+1);}}
   else if(val&&typeof val==='object')visit(id,val,depth+1);
  }
 };
 for(const e of value.events||[])if(Number.isInteger(e.source?.id)){if(!parent.has(e.source.id))parent.set(e.source.id,e.source.id);visit(e.source.id,e.params);}
 const groupHosts=new Map();for(const [id,set]of hosts)for(const h of set)add(groupHosts,find(id),h);
 const result=new Map();for(const [id,set]of ips)for(const ip of set)for(const h of groupHosts.get(find(id))||[])add(result,ip,h);
 return result;
}
module.exports={allowedGallery,summarize,read,load,addressHosts};
