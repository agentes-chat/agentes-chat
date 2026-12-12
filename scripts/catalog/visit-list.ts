import { SHOTS } from "../../apps/mobile/pictures/screens";
import { shardOf, shotsOf, linkOf } from "./phone";
const { PART, TOTAL } = process.env;
const rows = shardOf(shotsOf(SHOTS), Number(PART), Number(TOTAL));
console.log(JSON.stringify(rows.map(row => ({ ...row, link: linkOf(row, row.id) }))));
