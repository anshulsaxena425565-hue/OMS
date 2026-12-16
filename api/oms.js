import {get,put} from '@vercel/blob'
import {createHmac,randomUUID,scryptSync,timingSafeEqual} from 'node:crypto'
import seed from '../seed.js'
const file='private/oms.json', key=process.env.OMS_SETUP_CODE
const sign=x=>createHmac('sha256',key).update(x).digest('hex')
const equal=(a,b)=>timingSafeEqual(Buffer.from(sign(String(a))),Buffer.from(sign(String(b))))
function check(ok,msg='Check the supplied details.',status=400){if(!ok)throw Object.assign(Error(msg),{status})}
function str(x,max=100,min=0){check(typeof x==='string'&&x.trim().length>=min&&x.length<=max);return x.trim()}
function num(x,min=0){check(Number.isSafeInteger(x)&&x>=min&&x<=1000000);return x}
function one(x,list){check(list.includes(x));return x}
const fails=new Map()
export default async function handler(req,res){
 res.setHeader('Cache-Control','private, no-store')
 try{
 check(key&&process.env.BLOB_READ_WRITE_TOKEN,'Storage is unavailable.',503)
 const post=req.method==='POST',b=req.body||{},a=post?b.action:req.query.action
 check(post||req.method==='GET')
 if(post)check(req.headers['content-type']?.startsWith('application/json')&&req.headers.origin==='https://'+req.headers.host,'Invalid origin',403)
 const read=async path=>get(path,{access:'private',useCache:false})
 if(!post&&a==='image'){
 const id=req.query.id;check(/^[a-f0-9-]{36}$/.test(id))
 const photo=await read('products/'+id+'.webp');check(photo,'Image unavailable',404)
 res.setHeader('Content-Type','image/webp');res.setHeader('Cache-Control','public,max-age=86400')
 return res.end(Buffer.from(await new Response(photo.stream).arrayBuffer()))
 }
 const result=await read(file)
 const db=result?await new Response(result.stream).json():{products:seed,orders:[],live:false,shipping:0,version:0,contact:''}
 db.reviews??=[]
 const approved=db.reviews.filter(r=>r.status==='Published'&&db.products.some(p=>p.id===r.product&&p.status==='Published')).map(({product,rating,text,author,date})=>({product,rating,text,author,date}))
 const publicData=()=>({reviews:approved,products:db.products.filter(p=>p.status==='Published'||(!db.live&&p.status==='Sample')).map(({sku,...p})=>p),live:db.live,shipping:db.shipping,contact:db.contact})
 const state=()=>{const {hash,salt,...data}=db;return data}
 async function save(){
 db.version++
 if(result)check(result.blob.etag,'Cannot verify version',503)
 try{await put(file,JSON.stringify(db),{access:'private',addRandomSuffix:false,allowOverwrite:!!result,...(result?{ifMatch:result.blob.etag}:{})})}
 catch(e){console.error(e.name);check(false,'Could not save. Refresh before retrying.',409)}
 }
 if(!post&&a==='catalog')return res.json(publicData())
 if(post&&['review','track'].includes(a)){
 const ip='lookup:'+req.headers['x-real-ip'],now=Date.now()
 let f=fails.get(ip);if(!f||f.until<now)f={until:now+600000,count:0}
 fails.set(ip,f);check(++f.count<=20,'Try again in ten minutes.',429)
 const ref=str(b.ref,8,8).toLowerCase(),phone=str(b.phone,10,10)
 const o=db.orders.find(x=>x.id.slice(0,8)===ref&&x.phone===phone)
 check(o,'Check your order reference and mobile number.',404)
 if(a==='track')return res.json({status:o.status,tracking:o.tracking,items:o.items.map(({id,name})=>({id,name}))})
 check(o.status==='Delivered'&&o.items.some(x=>x.id===b.product),'Only delivered purchases can be reviewed.')
 check(!db.reviews.some(r=>r.order===o.id&&r.product===b.product),'You already submitted a review for this item.')
 db.reviews.unshift({id:randomUUID(),date:now,order:o.id,product:b.product,author:str(b.author,32,1),text:str(b.text,600,5),rating:one(b.rating,[1,2,3,4,5]),status:'Pending'})
 await save();return res.json({ok:true})
 }
 if(post&&a==='order'){
 check(db.live,'Orders are closed.')
 const id=str(b.id,36,36);check(/^[a-f0-9-]{36}$/.test(id))
 if(db.orders.some(o=>o.id===id))return res.json({id})
 check(Array.isArray(b.items)&&b.items.length>0&&b.items.length<=40)
 const phone=str(b.phone,10,10),pin=str(b.pin,6,6)
 check(/^[6-9]\d{9}$/.test(phone)&&/^[1-9]\d{5}$/.test(pin))
 const token=sign(req.headers['x-real-ip']||phone)
 check(db.orders.filter(o=>Date.now()-o.date<3600000&&(o.phone===phone||o.token===token)).length<5,'Please try later.',429)
 const items=b.items.map(l=>{
 const p=db.products.find(p=>p.id===l.id&&p.status==='Published'),q=num(l.q,1)
 check(p&&q<=10&&q<=p.stock&&p.price===l.price,'Stock or price changed. Refresh your bag.')
 const option=p.kind==='Standard'?'':one(l.option,p.options.split(',').map(x=>x.trim()))
 p.stock-=q
 return {id:p.id,name:p.name,sku:p.sku,price:p.price,q,option,note:p.kind==='Custom'?str(l.note||'',60):''}
 })
 const total=items.reduce((s,l)=>s+l.price*l.q,db.shipping)
 check(total===b.total,'Total changed. Refresh before ordering.')
 db.orders.unshift({id,token,date:Date.now(),name:str(b.name,80,2),phone,pin,address:str(b.address,300,10),items,total,shipping:db.shipping,status:'New',paid:false,tracking:'',notes:''})
 await save();return res.json({id})
 }
 const cookie=req.headers.cookie?.match(/(?:^|; *)bp_session=([^;]+)/)?.[1]||''
 const [expiry,mac]=cookie.split('.')
 const signature=t=>sign(t+':'+db.hash)
 const auth=!!db.hash&&Number(expiry)>Date.now()&&equal(signature(expiry),mac)
 function session(active){let t=Date.now()+28800000;res.setHeader('Set-Cookie','bp_session='+(active?t+'.'+signature(t):'')+'; HttpOnly; Secure; SameSite=Strict; Path=/api; Max-Age='+(active?28800:0))}
 if(post&&a==='logout'){session(false);return res.json({})}
 if(post&&a==='login'){
 const pass=str(b.password,128,12)
 const ip=req.headers['x-real-ip']||'default',now=Date.now()
 let f=fails.get(ip);if(!f||f.until<now)f={until:now+600000,count:0}
 fails.set(ip,f);check(++f.count<=10,'Try again in ten minutes.',429)
 if(!db.hash){
 check(equal(key,b.code),'Invalid setup code.',401)
 db.salt=randomUUID();db.hash=scryptSync(pass,db.salt,32).toString('hex');await save()
 }else check(equal(db.hash,scryptSync(pass,db.salt,32).toString('hex')),'Invalid password.',401)
 fails.delete(ip);session(true);return res.json(state())
 }
 if(!auth)return res.status(401).json({setup:!db.hash,error:'Sign in to continue.'})
 if(!post)return res.json(state())
 check(b.version===db.version,'Another change was saved. Refresh and try again.',409)
 if(a==='product'){
 const p=b.product,old=db.products.find(x=>x.id===p.id)
 check(!p.id||old)
 const sku=str(p.sku,40,1).toUpperCase()
 check(!db.products.some(x=>x!==old&&x.sku===sku),'SKU already exists.')
 const kind=one(p.kind,['Standard','Size','Custom']),options=str(p.options,300)
 check(kind==='Standard'||options.split(',').every(x=>x.trim()),'Enter comma-separated choices.')
 let image=old?.image
 if(p.photo){
 const bytes=Buffer.from(p.photo,'base64')
 check(bytes.length<800000&&bytes.toString('ascii',8,12)==='WEBP','Upload a smaller image.')
 const id=randomUUID()
 await put('products/'+id+'.webp',bytes,{access:'private',addRandomSuffix:false,contentType:'image/webp'})
 image='/api/oms?action=image&id='+id
 }
 check(image,'Choose a photo.')
 const next={id:old?.id??randomUUID(),sku,image,kind,options,status:one(p.status,['Published','Draft','Archived','Sample']),name:str(p.name,90,2),category:str(p.category,40,2),description:str(p.description,1500,2),price:num(p.price,1),stock:num(p.stock)}
 if(old)Object.assign(old,next);else db.products.unshift(next)
 }else if(a==='settings'){
 db.live=!!b.live;db.shipping=num(b.shipping);db.contact=str(b.contact,100)
 check(!db.live||db.products.some(p=>p.status==='Published'&&p.stock>0)&&db.contact,'Publish an in-stock product and enter support contact first.')
 }else if(a==='update'){
 const o=db.orders.find(x=>x.id===b.id);check(o)
 const flow={New:['Confirmed','Cancelled'],Confirmed:['Packed','Cancelled'],Packed:['Shipped','Cancelled'],Shipped:['Delivered','Returned'],Delivered:['Returned'],Cancelled:[],Returned:[]}
 one(b.status,[o.status,...flow[o.status]])
 if(b.status!==o.status&&['Cancelled','Returned'].includes(b.status))for(const l of o.items)db.products.find(p=>p.id===l.id).stock+=l.q
 Object.assign(o,{status:b.status,paid:!!b.paid,tracking:str(b.tracking,150),notes:str(b.notes,800)})
 }else if(a==='moderate'){
 const review=db.reviews.find(x=>x.id===b.id);check(review)
 review.status=one(b.status,['Published','Hidden'])
 }else if(a==='password'){
 db.salt=randomUUID();db.hash=scryptSync(str(b.password,128,12),db.salt,32).toString('hex')
 }else check(false)
 await save();if(a==='password')session(true);return res.json(state())
 }catch(e){if(!e.status)console.error(e.name);return res.status(e.status||500).json({error:e.status?e.message:'Service unavailable. Please retry.'})}
}
