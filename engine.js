/* A small deterministic structural causal model engine. No empirical estimation. */
(function(root){
'use strict';
const clone=x=>JSON.parse(JSON.stringify(x));
const seed=()=>({
  nodes:[
    {id:'season',name:'Seasonality',role:'context',unit:'index',base:1,x:60,y:75,note:'Assumed contextual factor.'},
    {id:'ads',name:'Advertising',role:'intervention',unit:'₹ Cr',base:0,x:60,y:235,note:'Campaign spend. Reference policy is zero.'},
    {id:'distribution',name:'Distribution',role:'intervention',unit:'%',base:65,x:60,y:395,note:'Coverage in percentage points.'},
    {id:'awareness',name:'Brand awareness',role:'mediator',unit:'index',base:50,x:360,y:150,note:'Illustrative logarithmic response to advertising.'},
    {id:'revenue',name:'Revenue',role:'outcome',unit:'₹ Cr',base:97,x:655,y:220,note:'Assumed no-campaign revenue, not an empirical estimate.'},
    {id:'profit',name:'Net contribution',role:'objective',unit:'₹ Cr',base:38.8,x:950,y:300,note:'Contribution after advertising only; excludes other operating costs.'}
  ],
  edges:[
    {id:'e1',from:'season',to:'revenue',coefficient:4,transform:'linear',note:'Assumed effect per index point.'},
    {id:'e2',from:'ads',to:'awareness',coefficient:10/Math.log(3),transform:'log',note:'Calibrated to +10 awareness points at ₹10 Cr spend.'},
    {id:'e3',from:'awareness',to:'revenue',coefficient:.8,transform:'linear',note:'Assumed revenue per awareness point.'},
    {id:'e4',from:'distribution',to:'revenue',coefficient:.25,transform:'linear',note:'Assumed incremental revenue per coverage point.'},
    {id:'e5',from:'revenue',to:'profit',coefficient:.4,transform:'linear',note:'Assumed incremental contribution margin.'},
    {id:'e6',from:'ads',to:'profit',coefficient:-1,transform:'linear',note:'Advertising cost deducted directly.'}
  ],
  scenarios:[{id:'reference',name:'Reference',values:{}},{id:'campaign',name:'Campaign',values:{ads:10}},{id:'expansion',name:'Distribution push',values:{ads:5,distribution:75}}]
});
function order(model){
  const nodes=new Map(model.nodes.map(n=>[n.id,n]));
  if(nodes.size!==model.nodes.length)throw Error('Duplicate variable ID');
  const indegree=new Map([...nodes.keys()].map(id=>[id,0])), outgoing=new Map([...nodes.keys()].map(id=>[id,[]]));
  for(const e of model.edges){if(!nodes.has(e.from)||!nodes.has(e.to))throw Error('Relationship refers to a missing variable'); indegree.set(e.to,indegree.get(e.to)+1);outgoing.get(e.from).push(e.to);}
  const queue=[...indegree].filter(([,d])=>d===0).map(([id])=>id);const result=[];
  while(queue.length){const id=queue.shift();result.push(id);for(const t of outgoing.get(id)){indegree.set(t,indegree.get(t)-1);if(indegree.get(t)===0)queue.push(t);}}
  if(result.length!==nodes.size)throw Error('This relationship creates a cycle. The current engine requires an acyclic graph.');
  return result;
}
function evaluate(model, interventions={}){
  const sorted=order(model),vals=Object.create(null),nodes=Object.fromEntries(model.nodes.map(n=>[n.id,n]));
  for(const id of Object.keys(interventions))if(!Object.hasOwn(nodes,id))throw Error('Unknown intervention variable: '+id);
  for(const e of model.edges){
    if(!Number.isFinite(e.coefficient))throw Error('Invalid relationship coefficient');
    if(!['linear','log'].includes(e.transform))throw Error('Unknown response function: '+e.transform);
    if(e.transform==='log'){
      const scale=(e.scale===undefined||e.scale===null)?5:e.scale;
      if(typeof scale!=='number'||!Number.isFinite(scale)||scale<=0)throw Error('Log response requires a positive finite scale');
    }
  }
  for(const id of sorted){
    const n=nodes[id];if(!Number.isFinite(n.base))throw Error('Invalid reference value: '+n.name);
    if(Object.hasOwn(interventions,id)){
      if(!['intervention','context'].includes(n.role))throw Error('Only intervention and context variables can be set.');
      const raw=interventions[id];
      const ov=(raw!==null&&typeof raw==='object'&&!Array.isArray(raw))
        ?(raw.mode==='do'?raw.value:NaN)
        :raw;
      if(!Number.isFinite(ov))throw Error('Invalid intervention value');
      vals[id]=ov;continue;
    }
    let v=n.base;
    for(const e of model.edges.filter(e=>e.to===id)){
      const diff=vals[e.from]-nodes[e.from].base;
      if(!Number.isFinite(e.coefficient))throw Error('Invalid relationship coefficient');
      if(e.transform==='log'){
        const scale=(e.scale===undefined||e.scale===null)?5:e.scale;
        if(typeof scale!=='number'||!Number.isFinite(scale)||scale<=0)throw Error('Log response requires a positive finite scale');
        if(diff<=-scale)throw Error('Log response requires a change greater than −'+scale);
        v+=e.coefficient*Math.log1p(diff/scale);
      }else{
        v+=e.coefficient*diff;
      }
    }
    if(!Number.isFinite(v))throw Error('Non-finite model result');
    vals[id]=v;
  }return Object.fromEntries(Object.entries(vals));
}
const api={seed,clone,order,evaluate};if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.CausalEngine=api;
})(typeof globalThis!=='undefined'?globalThis:this);
