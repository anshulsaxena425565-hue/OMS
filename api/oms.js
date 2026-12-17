import {get,put,head} from '@vercel/blob'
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
 async function writeTag(path,observed){
 check(observed,'Cannot verify version',503)
 if(!observed.startsWith('W/'))return observed
 const current=await head(path)
 check(current.etag&&current.etag===observed.slice(2),'Another change was saved. Refresh before retrying.',409)
 return current.etag
 }
 const result=await read(file)
 const db=result?await new Response(result.stream).json():{products:seed,orders:[],live:false,shipping:0,version:0,contact:''}
 db.reviews??=[]
 db.log??=[]
 db.store??={threshold:0,low:5,headline:'',banner:'',returns:'',delivery:'',code:'',percent:0,minimum:0}
 function log(text){db.log.unshift({date:Date.now(),text});db.log.length=Math.min(db.log.length,300)}
 function costs(items){
 const subtotal=items.reduce((n,l)=>n+l.price*l.q,0)
 const shipping=db.store.threshold&&subtotal>=db.store.threshold?0:db.shipping
 const code=str(b.code||'',24).toUpperCase()
 check(!code||code===db.store.code&&subtotal>=db.store.minimum,'Offer unavailable or minimum order not met.')
 const discount=code?Math.floor(subtotal*db.store.percent/100):0
 return {shipping,discount,code,total:subtotal+shipping-discount}
 }
 const approved=db.reviews.filter(r=>r.status==='Published'&&db.products.some(p=>p.id===r.product&&p.status==='Published')).map(({product,rating,text,author,date})=>({product,rating,text,author,date}))
 const samples=[1699,799,199,1399,749,999,599,399,179]
 function withPrice(p){
 if(p.status!=='Sample'||p.mrp!==undefined)return p
 const example=samples[p.id]
 return {...p,mrp:example>p.price?example:0}
 }
 const publicData=()=>({store:db.store,reviews:approved,products:db.products.map(withPrice).filter(p=>p.status==='Published'||(!db.live&&p.status==='Sample')).map(({sku,...p})=>p),live:db.live,shipping:db.shipping,contact:db.contact})
 const state=()=>{const {hash,salt,...data}=db;return {...data,products:data.products.map(withPrice),orders:data.orders.map(({token,customer,...o})=>o)}}
 async function save(){
 db.version++
 const tag=result?await writeTag(file,result.blob.etag):null
 try{await put(file,JSON.stringify(db),{access:'private',addRandomSuffix:false,allowOverwrite:!!result,...(result?{ifMatch:tag}:{})})}
 catch(e){console.error('Store update',e.constructor.name)
 if(e.constructor.name==='BlobPreconditionFailedError')check(false,'Another change was saved. Refresh before retrying.',409)
 check(false,'Storage could not save this update. Please retry.',503)}
 }
 if(!post&&a==='catalog')return res.json(publicData())
 const sessionId=req.headers.cookie?.match(/(?:^|; *)bp_customer=([^;]+)/)?.[1]||''
 const [uid,expires,proof]=sessionId.split('.')
 const stamp=(id,t)=>sign('shopper:'+id+':'+t)
 const signed=/^[a-f0-9]{64}$/.test(uid)&&Number(expires)>Date.now()&&equal(proof,stamp(uid,expires))
 function setCustomer(id){
 const t=Date.now()+604800000
 res.setHeader('Set-Cookie','bp_customer='+(id?[id,t,stamp(id,t)].join('.'):'')+'; Secure; HttpOnly; SameSite=Lax; Path=/api; Max-Age='+(id?604800:0))
 }
 const customerPath=id=>'private/shoppers/'+id+'.json'
 async function customer(id){
 const r=await read(customerPath(id))
 return r?{record:await new Response(r.stream).json(),etag:r.blob.etag}:null
 }
 const summary=(id,u)=>({name:u.name,email:u.email,orders:[...u.demos,...db.orders.filter(o=>o.customer===id).map(({token,notes,customer,...order})=>order)].sort((x,y)=>y.date-x.date)})
 if(post&&a==='signout'){setCustomer(null);return res.json({})}
 if(post&&['register','signin'].includes(a)){
 const email=str(b.email,180,5).toLowerCase(),pass=str(b.password,128,10)
 check(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email),'Enter a valid email.')
 const ip='account:'+req.headers['x-real-ip'],now=Date.now()
 let f=fails.get(ip);if(!f||f.until<now)f={until:now+600000,count:0}
 fails.set(ip,f);check(++f.count<=15,'Please try later.',429)
 const id=sign('email:'+email),found=await customer(id),salt=found?.record.salt||randomUUID(),hash=scryptSync(pass,salt,64).toString('hex')
 let user=found?.record
 if(a==='register'){
 check(!found,'Account exists. Please sign in.',409)
 user={salt,hash,email,name:str(b.name,80,2),demos:[]}
 await put(customerPath(id),JSON.stringify(user),{access:'private',addRandomSuffix:false,allowOverwrite:false})
 }else check(user&&equal(hash,user.hash),'Incorrect email or password.',401)
 setCustomer(id);return res.json(summary(id,user))
 }
 if(!post&&a==='me'){
 if(!signed)return res.json(null)
 const u=await customer(uid)
 return res.json(u?summary(uid,u.record):null)
 }
 if(post&&a==='demo'){
 check(!db.live,'Demo checkout is closed. Refresh the shop.')
 check(Array.isArray(b.items)&&b.items.length&&b.items.length<=40)
 const id=str(b.id,36,36);check(/^[a-f0-9-]{36}$/.test(id))
 const items=b.items.map(l=>{
 const p=publicData().products.find(p=>p.id===l.id),q=num(l.q,1)
 check(p&&q<=10&&p.price===l.price,'Product changed. Refresh the shop.')
 return {id:p.id,name:p.name,mrp:p.mrp||0,price:p.price,q,option:str(l.option||'',100),note:str(l.note||'',60)}
 })
 const demo={id,items,date:Date.now(),demo:true,status:'Demo complete',method:one(b.method,['Demo UPI','Demo card','Demo COD']),...costs(items)}
 check(b.total===demo.total)
 if(b.member){
 check(signed,'Please sign in again.',401)
 const u=await customer(uid);check(u?.etag,'Sign in again.',401)
 const existing=u.record.demos.find(o=>o.id===id)
 if(existing)return res.json(existing)
 u.record.demos=[demo,...u.record.demos].slice(0,25)
 await put(customerPath(uid),JSON.stringify(u.record),{access:'private',addRandomSuffix:false,allowOverwrite:true,ifMatch:await writeTag(customerPath(uid),u.etag)})
 }
 return res.json(demo)
 }
 if(post&&['review','track','request'].includes(a)){
 const ip='lookup:'+req.headers['x-real-ip'],now=Date.now()
 let f=fails.get(ip);if(!f||f.until<now)f={until:now+600000,count:0}
 fails.set(ip,f);check(++f.count<=20,'Try again in ten minutes.',429)
 const ref=str(b.ref,8,8).toLowerCase(),phone=str(b.phone,10,10)
 const o=db.orders.find(x=>x.id.slice(0,8)===ref&&x.phone===phone)
 check(o,'Check your order reference and mobile number.',404)
 if(a==='request'){
 check(['New','Confirmed','Packed','Delivered'].includes(o.status)&&!o.request,'This order cannot accept a new request.')
 o.request={type:o.status==='Delivered'?'Return':'Cancellation',reason:str(b.reason,300,4),state:'Pending',date:Date.now()}
 log(o.request.type+' requested · #'+ref);await save();return res.json({ok:true})
 }
 if(a==='track')return res.json({status:o.status,request:o.request?.state,history:o.history||[],paid:o.paid,refunded:o.refunded,tracking:o.tracking,items:o.items.map(({id,name})=>({id,name}))})
 check(o.status==='Delivered'&&o.items.some(x=>x.id===b.product),'Only delivered purchases can be reviewed.')
 check(!db.reviews.some(r=>r.order===o.id&&r.product===b.product),'You already submitted a review for this item.')
 db.reviews.unshift({id:randomUUID(),date:now,order:o.id,product:b.product,author:str(b.author,32,1),text:str(b.text,600,5),rating:one(b.rating,[1,2,3,4,5]),status:'Pending'})
 await save();return res.json({ok:true})
 }
 if(post&&a==='order'){
 check(db.live,'Orders are closed.')
 if(b.member)check(signed,'Sign in again before ordering.',401)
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
 return {id:p.id,name:p.name,sku:p.sku,mrp:p.mrp||0,price:p.price,q,option,note:p.kind==='Custom'?str(l.note||'',60):''}
 })
 const prices=costs(items),total=prices.total
 check(!db.orders.some(o=>o.id.slice(0,8)===id.slice(0,8)),'Order reference conflict. Please retry with a fresh cart.')
 check(total===b.total,'Total changed. Refresh before ordering.')
 db.orders.unshift({id,customer:signed&&b.member?uid:null,token,date:Date.now(),name:str(b.name,80,2),phone,pin,address:str(b.address,300,10),items,...prices,history:[{date:Date.now(),status:'New'}],status:'New',paid:false,tracking:'',notes:''})
 log('New order #'+id.slice(0,8)+' · '+items.map(l=>l.sku+' −'+l.q).join(', '))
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
 if(a==='bulk'){
 check(Array.isArray(b.ids)&&b.ids.length&&b.ids.length<=500)
 const ids=new Set(b.ids),selected=db.products.filter(p=>ids.has(p.id))
 check(selected.length===ids.size)
 for(const p of selected){
 const prev=p.stock
 if(b.mode==='stock'){
 check(Number.isSafeInteger(b.delta)&&b.delta!==0)
 p.stock=num(p.stock+b.delta)
 log(p.sku+' · stock '+prev+' → '+p.stock+' · '+str(b.reason,90,2))
 }else{
 p.status=one(b.mode,['Published','Draft','Archived'])
 log(p.sku+' · '+p.status)
 }
 }
 }else if(a==='product'){
 const p=b.product,old=db.products.find(x=>x.id===p.id)
 check(!p.id||old)
 const mrp=num(p.mrp??old?.mrp??0)
 check(!mrp||mrp>=p.price,'MRP must be at least the selling price.')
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
 const other=[]
 if(p.gallery){
 check(Array.isArray(p.gallery)&&p.gallery.length<=3)
 for(const src of p.gallery){
 if(old?.gallery?.includes(src)){other.push(src);continue}
 const bytes=Buffer.from(src,'base64')
 check(bytes.length<800000&&bytes.toString('ascii',8,12)==='WEBP','Choose smaller photos.')
 const id=randomUUID()
 await put('products/'+id+'.webp',bytes,{access:'private',addRandomSuffix:false,contentType:'image/webp'})
 other.push('/api/oms?action=image&id='+id)
 }
 }
 const next={mrp,featured:!!p.featured,gallery:p.gallery?other:old?.gallery||[],id:old?.id??randomUUID(),sku,image,kind,options,status:one(p.status,['Published','Draft','Archived','Sample']),name:str(p.name,90,2),category:str(p.category,40,2),description:str(p.description,1500,2),price:num(p.price,1),stock:num(p.stock)}
 log(sku+' · '+next.status+' · stock '+(old?.stock||0)+' → '+next.stock)
 if(old)Object.assign(old,next);else db.products.unshift(next)
 }else if(a==='store'){
 const code=str(b.code,24).toUpperCase(),percent=num(b.percent)
 check(!code||/^[A-Z0-9_-]{3,24}$/.test(code)&&percent>=1&&percent<=90,'Use a 3–24 character code with a discount of 1–90%.')
 db.store={code,percent,minimum:num(b.minimum),threshold:num(b.threshold),low:num(b.low),headline:str(b.headline,130),banner:str(b.banner,120),returns:str(b.returns,900),delivery:str(b.delivery,500)}
 log('Storefront and offer settings updated')
 }else if(a==='settings'){
 log(b.live?'Saved COD settings':'Saved preview settings')
 db.live=!!b.live;db.shipping=num(b.shipping);db.contact=str(b.contact,100)
 check(!db.live||db.products.some(p=>p.status==='Published'&&p.stock>0)&&db.contact,'Publish an in-stock product and enter support contact first.')
 }else if(a==='update'){
 const o=db.orders.find(x=>x.id===b.id);check(o)
 const flow={New:['Confirmed','Cancelled'],Confirmed:['Packed','Cancelled'],Packed:['Shipped','Cancelled'],Shipped:['Delivered','Returned'],Delivered:['Returned'],Cancelled:[],Returned:[]}
 one(b.status,[o.status,...flow[o.status]])
 if(o.request?.state==='Pending'){
 const resolution=one(b.resolution||'Pending',['Pending','Approved','Declined'])
 o.request.state=['Cancelled','Returned'].includes(b.status)?'Completed':resolution
 }
 if(o.request?.state==='Approved'&&['Cancelled','Returned'].includes(b.status))o.request.state='Completed'
 if(b.status!==o.status){
 o.history??=[{date:o.date,status:o.status}]
 o.history.push({date:Date.now(),status:b.status})
 if(b.status==='Cancelled'||(b.status==='Returned'&&b.restock!==false)){
 for(const l of o.items){db.products.find(p=>p.id===l.id).stock+=l.q;log(l.sku+' +'+l.q+' · '+b.status)}
 }
 }
 if(b.refunded)check(b.paid&&['Cancelled','Returned'].includes(b.status),'Only closed paid orders can be marked refunded.')
 o.refunded=!!b.refunded
 log('#'+o.id.slice(0,8)+' · '+b.status+' · '+(o.refunded?'Refund recorded':b.paid?'Paid':'Unpaid'))
 Object.assign(o,{status:b.status,paid:!!b.paid,tracking:str(b.tracking,150),notes:str(b.notes,800)})
 }else if(a==='moderate'){
 const review=db.reviews.find(x=>x.id===b.id);check(review)
 log('Review · '+b.status)
 review.status=one(b.status,['Published','Hidden'])
 }else if(a==='password'){
 check(equal(db.hash,scryptSync(str(b.current,128,12),db.salt,32).toString('hex')),'Current password is incorrect.')
 db.salt=randomUUID();db.hash=scryptSync(str(b.password,128,12),db.salt,32).toString('hex')
 }else check(false)
 await save();if(a==='password')session(true);return res.json(state())
 }catch(e){if(!e.status)console.error(e.name);return res.status(e.status||500).json({error:e.status?e.message:'Service unavailable. Please retry.'})}
}
