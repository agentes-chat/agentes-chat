import { expect, test } from "bun:test";
import { createToastStore, toastLifts } from "@/lib/toast";

test("each toast is lifted over the newer ones under it: their heights and a gap each", () => {
  expect(toastLifts([76, 104, 52])).toEqual([
    { y: 156, n: 2 },
    { y: 52, n: 1 },
    { y: 0, n: 0 },
  ]);
  expect(toastLifts([])).toEqual([]);
});

test("a toast given no tone is a done confirmation, green like the phone's, never the informational blue", () => {
  const store = createToastStore();
  store.show("Link copiado");
  store.show("Pedido enviado", "info");
  expect(store.get().map((x) => x.tone)).toEqual(["success", "info"]);
});
