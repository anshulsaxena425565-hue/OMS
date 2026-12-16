
const cats=['All products','Astrology','Mandala art','Keychains','Viral finds'],products=[
['Custom Dot Mandala',2,1299,'Choose a colour palette for your circular wall art. Add a name or a short dedication.'],
['Rudraksha Mala',1,599,'A strand of textured brown beads finished with a red tassel.'],
['Daisy Keychain',3,149,'A glossy pink flower with a gold-tone ring for keys or bags.'],
['Portable Mixer',4,999,'A mint green portable blender for single-serve smoothies.'],
['Little Heart T-shirt',4,549,'A pink crew neck with a tiny white heart detail.'],
['Posture Corrector',4,699,'Black shoulder straps with a cross-back design.'],
['Indigo Mandala Coasters',2,449,'Blue and white dot patterns for your tea table.'],
['Rudraksha Bracelet',1,299,'A simple wrist loop of textured rudraksha beads.'],
['Smiley Keychain',3,129,'A sunshine yellow charm with a gold-tone ring.']]

export default products.map(([name,c,price,description],id)=>({id:String(id),name,category:cats[c],price,description,image:"/"+id+".svg",sku:"BP-00"+(id+1),stock:0,status:"Sample",kind:id===0?"Custom":id===4?"Size":"Standard",options:id===0?"Festival brights, Ocean blues, Earth tones":id===4?"S, M, L, XL":""}))