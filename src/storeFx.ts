import { EUR_CENTS, type CommerceProduct } from "./commerceCatalog";

const source="https://www.cbr.ru/scripts/XML_daily.asp";
type Rate={ units:number; date:string };
let cached:{rate:Rate; until:number}|undefined;

// Values and tags used here are ASCII even in a Windows-1251 XML response.
// Store RUB per EUR in ten-thousandths, so the final kopeck is rounded once.
export function parseRate(xml:string,now:number):Rate|null {
  const date=xml.match(/<ValCurs\b[^>]*\bDate="(\d\d)\.(\d\d)\.(\d{4})"/);
  const eur=xml.match(/<Valute\b[^>]*>[\s\S]*?<\/Valute>/g)?.find(x=>/<CharCode>EUR<\/CharCode>/.test(x));
  const value=eur?.match(/<Value>(\d{1,3})[,.](\d{1,4})<\/Value>/);
  if(!date || !eur || !value || !/<Nominal>1<\/Nominal>/.test(eur))return null;
  const day=date[3]+"-"+date[2]+"-"+date[1];
  const stamp=Date.parse(day+"T00:00:00Z");
  if(!Number.isFinite(stamp)||new Date(stamp).toISOString().slice(0,10)!==day||
    now-stamp>14*86400000||stamp-now>2*86400000)return null;
  const units=Number(value[1])*10000+Number(value[2].padEnd(4,"0"));
  return units>=100000 && units<=5000000 ? {units,date:day} : null;
}

export async function getRate(now:number):Promise<Rate|null> {
  if(cached && cached.until>now)return cached.rate;
  try {
    const response=await fetch(source,{redirect:"manual",signal:AbortSignal.timeout(3500),
      cf:{cacheEverything:true,cacheTtlByStatus:{"200":3600,"400-599":0}}});
    if(!response.ok)return null;
    const rate=parseRate(await response.text(),now);
    if(rate)cached={rate,until:now+3600000};
    return rate;
  }catch{return null}
}

export function rubMinor(product:CommerceProduct,rate:Rate) {
  return Math.round(EUR_CENTS[product]*rate.units/10000);
}
