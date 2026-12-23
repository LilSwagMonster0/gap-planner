// Shared by the legacy research promotion and the fingerprint-bound Solis path.
type PickSource={kind:string;title:string;summary:string|null;url:string;priceUsd:number|null;locationId:string|null};
export const normalizePickTaskTitle=(value:string)=>value.trim().toLowerCase().replace(/\s+/g,' ').replace(/[.!]+$/,'');
export function pickTaskFields(pick:PickSource){
  const verbs:Record<string,string>={STAY:'Book stay',TRANSIT:'Book transit',FOOD:'Try',ACTIVITY:'Do'};
  const categories:Record<string,string>={STAY:'HOSTEL',TRANSIT:'FLIGHT',FOOD:'MISC',ACTIVITY:'MISC'};
  const kind=Object.hasOwn(verbs,pick.kind)?pick.kind:'ACTIVITY';
  return {title:`${verbs[kind]}: ${pick.title}`.slice(0,200),category:categories[kind],
    notes:[pick.summary,pick.url].filter(Boolean).join('\n\n'),locationId:pick.locationId,
    status:'TODO',priority:'P2',costEstimateUsd:pick.priceUsd};
}
