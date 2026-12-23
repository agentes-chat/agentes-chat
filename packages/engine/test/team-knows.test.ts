import { expect, test } from "bun:test";
import { holdsAddress, pageAddress, pageName } from "../src";

test("a page's address is what people paste, without what may be private in it", () => {
  expect(pageAddress("https://www.crm.example.com/deals/7/?token=secret#notes")).toBe("crm.example.com/deals/7");
  expect(pageAddress("https://crm.example.com/")).toBeNull();
  expect(pageAddress("chrome://settings")).toBeNull();
});

test("text holds a page's address whole, never another page's that starts alike", () => {
  const holds = (text: string) => holdsAddress(text, "crm.example.com/deals/7");
  expect(holds("See https://crm.example.com/deals/7.")).toBe(true);
  expect(holds("[the deal](https://www.CRM.example.com/deals/7/?tab=notes)")).toBe(true);
  expect(holds("https://crm.example.com/deals/70 and then crm.example.com/deals/7")).toBe(true);
  expect(holds("https://crm.example.com/deals/70")).toBe(false);
  expect(holds("https://crm.example.com/deals/7/files")).toBe(false);
  expect(holds("https://old.crm.example.com/deals/7")).toBe(false);
  expect(holds("https://oldcrm.example.com/deals/7")).toBe(false);
});

test("a page's name is taken apart from the site's, and too little of one is none", () => {
  expect(pageName("(3) Re: Proposta de fotos - Caixa de entrada - Mail")).toBe("Proposta de fotos");
  expect(pageName("Padaria Modelo · CRM")).toBe("Padaria Modelo");
  expect(pageName("Inbox")).toBeNull();
});
