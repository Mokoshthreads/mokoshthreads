import { readFile } from "node:fs/promises";
export async function catalogue(path) {
  const rows = JSON.parse(await readFile(path, "utf8"));
  const items = rows.filter((w) => w.sold !== true && !w.collectionLink);
  const seen = new Set();
  return items.map((w) => {
    if (
      !w.id ||
      seen.has(w.id) ||
      !Number.isSafeInteger(w.price) ||
      w.price < 1
    )
      throw Error("Invalid purchasable watch catalogue");
    seen.add(w.id);
    // Fixed MYR selling price, matching the site's existing SGD × 3.10 display.
    return {
      id: w.id,
      name: w.name,
      image: new URL(w.image, "https://mokoshthreads.com/watches/").href,
      sgd: w.price * 100,
      myr: w.price * 310,
    };
  });
}
