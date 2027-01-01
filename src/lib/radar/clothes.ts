import type { RadarAd } from "@/lib/radar/core";

/**
 * «Só roupa»: roupa, calçado, malas e lenços, pelas palavras dos anúncios, em alemão, italiano, francês, espanhol, português e inglês.
 * É uma leitura de texto, não da fotografia: pode falhar, e por isso o que fica de fora mostra-se na app.
 */

/** Chegam para reconhecer mesmo dentro de outra palavra, como «Rollkragenpullover». */
const INSIDE = [
  "pullover", "strickjacke", "jacke", "mantel", "kleider", "hemden", "stiefel", "schuhe", "sneaker", "bekleidung", "blazer", "cardigan", "leggings", "hoodie", "sweater", "sweatshirt", "trousers", "footwear", "knitwear",
  "abbigliamento", "giacca", "giacche", "giubb", "cappott", "maglion", "camicia", "camicie", "pantalon", "calzatur", "stivali", "mocassin", "chaqueta", "abrigo", "vestido", "camiseta", "zapato", "zapatilla", "blouson", "manteau", "mutze", "chaussure", "casaco", "camisola",
];
/** Curtas ou ambíguas: só como palavra inteira. */
const WHOLE = new Set([
  "kleid", "hose", "hosen", "rock", "röcke", "bluse", "blusen", "hemd", "weste", "westen", "mode", "damenmode", "herrenmode", "schal", "schals", "mütze", "mützen", "strick", "anzug", "tasche", "taschen", "handtasche", "handtaschen",
  "jacket", "jackets", "coat", "coats", "dress", "dresses", "shirt", "shirts", "tshirt", "jeans", "denim", "skirt", "skirts", "pants", "jumper", "tunic", "tunics", "blouse", "blouses", "shoes", "boots", "apparel", "outfit", "outfits", "clothing", "clothes", "fashion", "scarf", "scarves", "bag", "bags", "pochette", "handbag", "handbags", "wardrobe", "menswear", "womenswear",
  "maglia", "maglie", "maglietta", "magliette", "felpa", "felpe", "gonna", "gonne", "vestito", "vestiti", "abito", "abiti", "scarpa", "scarpe", "piumino", "piumini", "borsa", "borse", "sciarpa", "sciarpe", "camicetta", "pantaloni", "pantaloncini", "completo", "capi", "capispalla", "moda",
  "veste", "vestes", "robe", "robes", "chemise", "chemises", "pull", "pulls", "jupe", "jupes", "doudoune", "doudounes", "gilet", "gilets", "écharpe", "écharpes", "vêtement", "vêtements", "bottes", "bottines", "baskets", "tenue", "tenues", "maille",
  "chaquetas", "falda", "faldas", "camisa", "camisas", "jersey", "jerséis", "blusa", "blusas", "bufanda", "botas", "bolso", "bolsos", "prenda", "prendas", "ropa", "sudadera", "sudaderas", "vaqueros",
  "vestuário", "roupa", "saia", "saias", "calças", "sapatos", "cachecol", "malha", "malhas",
].map(plain));
/** Assuntos em que uma peça de roupa aparece por acaso: animais, moldes de tricô, joias, saúde e casa. */
const OTHER = [
  "hund", "katze", "welpe", "chien", "chienne", "chat", "chats", "gatto", "gatti", "cane", "cani", "cagnolino", "perro", "perros", "gato", "gatos", "dog", "dogs", "puppy", "cat", "cats", "paws", "haustier",
  "yarn", "garn", "wolle stricken", "modello gratuito", "modelli gratuiti", "free pattern", "strickmuster", "patron gratuit",
  "cardiologo", "colesterolo", "cholesterin", "diabetes", "azúcar alta", "tinnitus", "ischias", "parasiten", "compléments", "nahrungsergänzung", "supplement", "supplements", "gelenke", "douleurs",
  "schmuck", "halskette", "armband", "jewelry", "jewellery", "necklace", "bracelet", "gioielli", "collana", "collane", "bracciale", "bracciali", "bijou", "bijoux", "joyas", "collar", "pulsera", "epilateur", "epilateurs", "rasoir",
  "appendiabiti", "sofa", "divano", "divani", "canapé", "couch", "kissen", "küche", "cucina", "cuisine", "pfanne", "pans", "brot", "couette", "housse",
].map(plain);

function plain(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}
const words = (s: string) => plain(s).replace(/[^a-z0-9]+/g, " ").trim().split(" ");

function saysClothes(text: string): boolean {
  return words(text).some((w) => WHOLE.has(w) || INSIDE.some((k) => w.includes(k)));
}
function saysOther(text: string): boolean {
  const t = ` ${words(text).join(" ")} `;
  return OTHER.some((k) => t.includes(` ${k} `));
}

/** Um anúncio que conta uma história fala de «calças» ou de «casaco» por acaso: do texto só conta o princípio. */
const START = 200;
/** Parte dos anúncios da loja que tem de falar de roupa, quando o próprio anúncio não o diz. */
const SHARE = 0.25;

/** Decide anúncio a anúncio, com o que se leu da mesma página na mesma pesquisa. */
export function clothesFilter(ads: readonly RadarAd[]): (ad: RadarAd) => boolean {
  const pages = new Map<string, { total: number; clothes: number; other: number }>();
  for (const a of new Map(ads.map((x) => [x.id, x])).values()) {
    const p = pages.get(a.pageId) ?? { total: 0, clothes: 0, other: 0 };
    const text = `${a.title} ${a.body.slice(0, START)}`;
    const other = saysOther(text);
    p.total++;
    if (other) p.other++;
    else if (saysClothes(text)) p.clothes++;
    pages.set(a.pageId, p);
  }
  return (ad) => {
    if (saysOther(`${ad.title} ${ad.pageName} ${ad.body.slice(0, START)}`)) return false;
    if (saysClothes(`${ad.title} ${ad.pageName} ${ad.domain}`)) return true;
    const p = pages.get(ad.pageId);
    return Boolean(p && p.clothes > p.other && p.clothes / p.total >= SHARE);
  };
}
