/* Reads a refund policy with plain rules, in the page and without any model. It shows what code can decide and where
   the wording leaves room. It is a reading aid: in a real case GenLayer validators apply the policy, not this. */
const PolicyCheck=(()=>{
const NUM={one:1,two:2,three:3,four:4,five:5,six:6,seven:7,ten:10,fourteen:14,twenty:20,thirty:30,sixty:60,ninety:90};
const UNIT={hour:1/24,day:1,week:7,month:30,year:365};
const VAGUE=["reasonable","reasonably","at our discretion","sole discretion","may be refunded","case by case","normally","usually","generally","in most cases","if possible","where appropriate","significant","significantly","substantial","materially","promptly","satisfactory","good condition","as soon as possible","exceptional","certain circumstances","we may"];
const REASONS={
  broken:{label:"It does not work",words:["does not work","not work","does not open","defect","faulty","broken","damaged","malfunction","does not function","error"]},
  missing:{label:"It never arrived",words:["not arrive","never arrive","not delivered","non-delivery","undelivered","not received","lost in","missing","does not arrive"]},
  different:{label:"Not as described",words:["not as described","differs","different from","wrong item","misdescribed","description","not match"]},
  mind:{label:"I changed my mind",words:["change of mind","changed their mind","changes their mind","change your mind","changed your mind","no longer want","any reason","no questions","unwanted"]},
  twice:{label:"Charged twice",words:["charged twice","double charge","duplicate","billed twice","overcharge"]}};
const AGAINST=/\b(no refunds?|not refund(?:ed|able)?|non-?refundable|never refund(?:ed)?|cannot be refunded|can not be refunded|will not refund|do not refund|does not refund|no money back|final sale|sales? (?:is|are) final|excluded|excludes)\b/i;
const FOR=/\b(refund|refunded|refunds|money back|reimburse|return)\b/i;
const split=(t)=>t.replace(/\r/g,"").split(/(?<=[.!?])\s+|\n+/).map((s)=>s.trim()).filter(Boolean);
function windows(sentences){const out=[];
  sentences.forEach((s)=>{if(!/refund|return|money back|claim|cancel|reimburs/i.test(s))return;
    for(const m of s.matchAll(/\b(\d{1,3}|[a-z]+)[\s-]+(?:calendar |business |working )?(hour|day|week|month|year)s?\b/gi)){const n=/^\d/.test(m[1])?Number(m[1]):NUM[m[1].toLowerCase()];if(!n)continue;
      const before=s.slice(0,m.index).toLowerCase(),paying=/\b(paid|processed|credited|issued)\b[^.]*$/.test(before);
      if(!paying)out.push({days:n*UNIT[m[2].toLowerCase()],text:m[0],sentence:s})}});
  return out}
function check(text,{days=0,reason="broken",proof=true}={}){
  const all=split(text),rows=[],vague=[],w=windows(all),r=REASONS[reason],low=(s)=>s.toLowerCase();
  if(!all.length)return{verdict:"empty",rows,vague};
  const limits=[...new Set(w.map((x)=>x.days))];let time="open";
  if(!w.length)rows.push({state:"ask",text:"The policy names no time limit for a refund.",quote:""});
  else if(limits.length>1){const min=Math.min(...limits),max=Math.max(...limits);time=days<=min?"in":days>max?"out":"open";
    rows.push({state:time==="in"?"yes":time==="out"?"no":"ask",text:`The policy names different time limits (${[...new Set(w.map((x)=>x.text))].join(", ")}). Day ${days} is ${time==="in"?"within all of them":time==="out"?"after all of them":"within one and after another"}.`,quote:w[0].sentence})}
  else{time=days<=limits[0]?"in":"out";rows.push({state:time==="in"?"yes":"no",text:`Day ${days} is ${time==="in"?"within":"after"} ${w[0].text}.`,quote:w[0].sentence})}
  const about=all.filter((s)=>r.words.some((x)=>low(s).includes(x))),against=about.filter((s)=>AGAINST.test(s)),pro=about.filter((s)=>!AGAINST.test(s)&&FOR.test(s));
  const final=all.filter((s)=>/\ball sales (?:are )?final\b|\bno refunds?\b(?!.*\b(?:if|because|after|unless|for)\b)/i.test(s));
  let topic="open";
  if(pro.length&&!against.length){topic="for";rows.push({state:"yes",text:`A sentence covers "${r.label.toLowerCase()}".`,quote:pro[0]})}
  else if(against.length&&!pro.length){topic="against";rows.push({state:"no",text:`A sentence excludes "${r.label.toLowerCase()}".`,quote:against[0]})}
  else if(pro.length){rows.push({state:"ask",text:"Two sentences point in different directions.",quote:pro[0]});rows.push({state:"ask",text:"The other one:",quote:against[0]})}
  else if(final.length){topic="against";rows.push({state:"no",text:"The policy excludes refunds in general.",quote:final[0]})}
  else rows.push({state:"ask",text:`No sentence speaks about "${r.label.toLowerCase()}" and a refund together.`,quote:about[0]||""});
  const needs=all.find((s)=>/\b(proof|receipt|photo|evidence|screenshot|invoice)\b/i.test(s));
  rows.push(needs?{state:proof?"yes":"no",text:proof?"The policy asks for proof, and there is a public page to show.":"The policy asks for proof, and there is none.",quote:needs}
    :{state:proof?"yes":"ask",text:proof?"There is a public page to show what happened.":"There is no public page. Only the facts on chain and the other side's own words can show what happened.",quote:""});
  all.forEach((s)=>VAGUE.forEach((v)=>{const i=low(s).indexOf(v);if(i>=0&&!vague.some((x)=>x.sentence===s&&x.word.includes(v)))vague.push({word:v,sentence:s})}));
  const shaky=vague.some((v)=>rows.some((x)=>x.quote===v.sentence));
  const verdict=time==="out"||topic==="against"||(needs&&!proof)?"no":time==="in"&&topic==="for"&&proof&&!shaky?"yes":"ask";
  return{verdict,rows,vague};
}
return{check,REASONS,split};
})();
