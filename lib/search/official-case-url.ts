/** Spanish ACTION/language/prefix links identify the same official HJ decision. */
export function spainOfficialDecisionId(value:string):number|null {
  try {
    const url=new URL(value);
    if(url.protocol!=="https:"||url.hostname!=="hj.tribunalconstitucional.es"||url.username||url.password||(url.port&&url.port!=="443"))return null;
    const id=url.pathname.match(/^\/(?:HJ\/)?(?:es|en|fr)\/Resolucion\/Show\/(\d+)\/?$/i)?.[1];
    const number=Number(id);
    return id&&Number.isSafeInteger(number)&&number>0?number:null;
  } catch {return null;}
}
export function canonicalOfficialArticleUrl(sourceKey:string,value:string) {
  new URL(value); // Preserve the existing invalid-URL rejection contract.
  if(sourceKey==="es-tribunal-constitucional") {
    const id=spainOfficialDecisionId(value);
    if(id!==null)return "https://hj.tribunalconstitucional.es/HJ/es/Resolucion/Show/"+String(id);
  }
  return value;
}

