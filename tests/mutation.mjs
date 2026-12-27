// Breaks the contracts, the court and the keeper on purpose, one place at a time. Every break must fail a test.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { OWN_UNIT, ROOT, compileUnit } from "../scripts/compile.mjs";

const S = "TillbackSeat.sol", T = "Till.sol", F = "TillFactory.sol", K = "Checkout.sol", X = "Text.sol", C = "tillback_court.py";
const MUTANTS = [
  ["a withdrawn payment can be refunded", T, "if (withdrawn != 0) revert AlreadyWithdrawn(paymentId);", ""],
  ["a disputed payment can be taken out", T, "if (!seat.releasable(paymentIds[i])) revert PaymentDisputed(paymentIds[i]);", ""],
  ["anyone uses the Till", T, "if (msg.sender != shop) revert OnlyShop();", ""],
  ["the Till does not tell the seat about a refund", T, "seat.noteShopRefund(paymentId);", ""],
  ["the zero address can be paid", T, "to == address(0) || ", ""],
  ["any sender delivers a ruling", S, "msg.sender != mailbox || origin", "origin"],
  ["any origin chain counts", S, "origin != originDomain || sender", "sender"],
  ["any outbox counts", S, "|| sender != outbox) revert", ") revert"],
  ["any court counts", S, "|| source != court ", ""],
  ["the envelope's chain is ignored", S, "|| originChain != originDomain", ""],
  ["the envelope's version is ignored", S, "version != 1 || ", ""],
  ["message value is kept", S, "if (msg.value != 0) revert NoValue();", ""],
  ["a ruling on other facts counts", S, `if (facts != uint256(digest(id, round))) return _skip(id, round, verdict, "OTHER_FACTS");`, ""],
  ["a second ruling replaces the first", S, `if ((round == 1 ? c.verdict : c.verdict2) != 0) return _skip(id, round, verdict, "ALREADY_RULED");`, ""],
  ["a ruling counts outside its round", S, "if (roundOpen(id) != round) {", "if (false) {"],
  ["a late ruling is forgotten", S, "c.lateVerdict = uint8(verdict);", ""],
  ["an unknown verdict counts", S, "|| verdict > UNCLEAR ", ""],
  ["the answer is not part of the facts", S, "_statements[paymentId][0], _statements[paymentId][1]));", "_statements[paymentId][0]));"],
  ["the payment is not part of the facts", S, "paymentId, round, o, factory.policy(o.till, o.version), c.openedAt, texts", "round, factory.policy(o.till, o.version), texts"],
  ["anyone claims", S, "|| o.buyer != msg.sender) revert NotBuyer();", ") revert NotBuyer();"],
  ["the order reference is not compared", S, "if (keccak256(bytes(orderRef)) != keccak256(bytes(o.ref))) revert WrongOrder();", ""],
  ["a payment is claimed twice", S, "if (_cases[paymentId].openedAt != 0) revert AlreadyClaimed();", ""],
  ["the claim window has no end", S, "if (block.timestamp >= uint256(o.paidAt) + p.claimWindow) revert ClaimTooLate();", ""],
  ["the claim window is one second longer", S, "block.timestamp >= uint256(o.paidAt) + p.claimWindow", "block.timestamp > uint256(o.paidAt) + p.claimWindow"],
  ["a refunded payment is claimed", S, "if (refunded) revert AlreadyRefunded();", ""],
  ["the clause need not be in the policy", S, "if (!Text.contains(p.text, clause)) revert ClauseNotInPolicy();", ""],
  ["links go anywhere", S, "Text.checkLinks(links, hosts);", ""],
  ["anyone answers", S, "if (msg.sender != factory.ownerOf(o.till)) revert NotAllowed();", ""],
  ["the winner appeals", S, "if (msg.sender != loser) revert NotAllowed();", ""],
  ["the appellant replies to itself", S, "if (msg.sender != (c.appellant == shop ? o.buyer : shop)) revert NotAllowed();", ""],
  ["the reply time is one second longer", S, "block.timestamp < c.answerEnd", "block.timestamp <= c.answerEnd"],
  ["an unpaid bond counts", S, "if (!token.transferFrom(msg.sender, address(this), bond)) revert BondNotPaid();\n        if (token.balanceOf(address(this)) != before + bond) revert BondNotPaid();", "token.transferFrom(msg.sender, address(this), bond);"],
  ["a lost appeal costs nothing", S, "c.verdict2 == 0 || c.verdict2 == UNCLEAR || _refunds", "true || _refunds"],
  ["the bond is kept without a second ruling", S, "back = c.verdict2 == 0 || ", "back = "],
  ["a shop that gives in keeps its bond", S, "back = c.appellant == o.buyer;", "back = true;"],
  ["a bond is settled twice", S, "|| c.bondSettled) revert NothingToDo();", ") revert NothingToDo();"],
  ["a bond is settled too early", S, "if (!settled) revert WrongStage(stage(paymentId));", ""],
  ["a returned bond is paid twice", S, "returnable[msg.sender] = 0;", ""],
  ["held bonds are not reduced", S, "bondsHeld -= bond;", ""],
  ["unclear always refunds", S, "(verdict != NOT_OWED && p.refundByDefault)", "(verdict != NOT_OWED)"],
  ["silence of the court always refunds", S, "return (block.timestamp >= c.deadline, p.refundByDefault, c.deadline);", "return (block.timestamp >= c.deadline, true, c.deadline);"],
  ["money moves before the appeal window ends", S, "return (block.timestamp >= end, _refunds(c.verdict, p), end);", "return (true, _refunds(c.verdict, p), end);"],
  ["an owed refund never expires", S, "block.timestamp >= since + REFUND_EXPIRY ? Stage.Expired : Stage.RefundDue", "Stage.RefundDue"],
  ["a refund is paid at any stage", S, "if (s != Stage.RefundDue) revert WrongStage(s);", ""],
  ["a refund that moves nothing is reported", S, "if (refundTo != address(protocol) && token.balanceOf(address(protocol)) + amount != before) {\n            revert ProtocolStateChanged();\n        }", ""],
  ["an owed refund does not hold the payment", S, "return s == Stage.None || s == Stage.Kept", "return s == Stage.None || s == Stage.RefundDue || s == Stage.Kept"],
  ["the court can be replaced", S, "if (court != address(0)) revert AlreadySet();", ""],
  ["the protocol can be replaced", S, "if (address(protocol) != address(0)) revert AlreadySet();", ""],
  ["anyone sets the lock", S, "if (msg.sender != address(factory)) revert NotAllowed();", ""],
  ["the seat takes any protocol", S, "if (protocol_.arbiter() != address(this) || protocol_.fiatToken() != address(token)) revert BadConfig();", ""],
  ["a one-minute ruling window", S, "rulingWindow_ < 2 hours || ", ""],
  ["strangers change a policy", F, "if (ownerOf[till] != msg.sender) revert OnlyShop();", ""],
  ["a lock of zero seconds", F, "p.lock < MIN_LOCK || ", ""],
  ["claims overlap with the release", F, "|| p.claimWindow + CLAIM_GAP > p.lock", ""],
  ["one second to answer", F, "p.answerWindow < MIN_ANSWER || ", ""],
  ["the lock is not set", F, "seat.setLock(till, p.lock);", ""],
  ["a payment accepts any version", K, "if (version != live) revert PolicyChanged(live);", ""],
  ["dust is a payment", K, "amount < MIN_AMOUNT || ", ""],
  ["there is no cap", K, " || amount > MAX_AMOUNT", ""],
  ["one order is paid twice", K, "if (_paidPlusOne[key] != 0) revert OrderAlreadyPaid(_paidPlusOne[key] - 1);", ""],
  ["a payment without money is recorded", K, "token.balanceOf(address(protocol)) != before + amount || to", "to"],
  ["a number is a host", X, " || !_lower(b[labelStart])) revert BadHost();", ") revert BadHost();"],
  ["a host may end where the link goes on", X, "if (i - start == to - from) {", "if (i - start <= to - from) {"],
  ["a page has two spellings", X, `if (i + 1 < end && (b[i + 1] == "/" || b[i + 1] == ".")) revert BadLink();`, ""],
  ["other alphabets are plain text", X, "if (c > 0x20 && c < 0x7f)", "if (c > 0x20)"],
  ["validators do not compare the verdict", C, `for key in ("verdict", "pages", "again"):`, `for key in ("pages", "again"):`],
  ["validators do not compare the pages", C, `for key in ("verdict", "pages", "again"):`, `for key in ("verdict", "again"):`],
  ["validators do not look up the evidence", C, `if not stands(theirs["evidence_quote"], sources(case, pages, theirs["verdict"])):\n                return False`, "pass"],
  ["validators do not look up the policy sentence", C, `if not stands(theirs["policy_quote"], [fenced(case["policy"])]):\n                return False`, "pass"],
  ["extra fields are stored", C, `set(found) != {"verdict", "pages", "policy_quote", "evidence_quote", "again"}`, "False"],
  ["another quote needs no support", C, `return as_object(gl.nondet.exec_prompt(prompt, response_format="json")).get("supports") is True`, "return True"],
  ["validators believe the leader's block", C, `return read_brief(rpcs, seat, payment_id, theirs["block"]) == theirs`, "return True"],
  ["an old block is fine", C, " or max(heads) - block > MAX_BLOCK_AGE", ""],
  ["the chain id is not checked", C, `if int(rpc(url, "eth_chainId", []), 16) != ARC_CHAIN:`, "if False:"],
  ["nodes may disagree", C, "if len(answers) != 1:", "if False:"],
  ["a false outage is accepted", C, "read_brief(rpcs, seat, payment_id, None)\n                    return False", "read_brief(rpcs, seat, payment_id, None)\n                    return True"],
  ["a side proves its case with its own words", C, `if side == loser]`, "]"],
  ["the order reference is evidence", C, `for line in case["facts"][1:]]`, `for line in case["facts"]]`],
  ["words of the link are evidence", C, `citable(fenced(page["text"]), page["url"])`, `fenced(page["text"])`],
  ["brackets make a policy unquotable", C, `return plain(re.sub(r"[<>]{2,}", " ", plain(text)))`, `return re.sub(r"[<>]{2,}", " ", plain(text))`],
  ["cutting the link joins two halves", C, `"[-_./\\s]*".join(words), "\\n", out`, `"[-_./\\s]*".join(words) + " ", "", out`],
  ["orders to the judge are evidence", C, " or ADDRESSES_THE_JUDGE.search(quote)", ""],
  ["a page forges a marker", C, `plain(re.sub(r"[<>]{2,}", " ", plain(text)))`, `plain(text).replace("<<<", "").replace(">>>", "")`],
  ["a long page is used anyway", C, `if len(page["text"]) > MAX_PAGE_CHARS:`, "if False:"],
  ["an unread page is not mentioned in the ruling", C, `if loser == default_loser and any(p["side"] == loser for p in unread):`, "if False:"],
  ["a useless page helps the side that cited it", C, "if loser == default_loser and any", "if any"],
  ["a missing page ends the case at once", C, "MAX_LOOKS = 3", "MAX_LOOKS = 1"],
  ["looks have no gap", C, "if done and n[1] < last + LOOK_GAP:", "if False:"],
  ["a saved page counts for another link", C, `if found.get("url") != page["url"]:`, "if not found:"],
  ["a round is decided twice", C, `if key in self.rulings:\n            raise gl.vm.UserError("ALREADY_DECIDED")`, "pass"],
  ["a closed round is judged", C, "if n[2] not in (1, 2):", "if False:"],
  ["a page is saved without agreement", C, "leaders_res.calldata == leader_fn()", "True"],
  ["a page is read under every spelling", C, `return key.rstrip("/")`, "return key"],
];

const tmp = path.join(ROOT, "build", `mutant-${process.pid}`);
fs.mkdirSync(tmp, { recursive: true });
const run = (cmd, args, env) => spawnSync(cmd, args, { cwd: ROOT, env: { ...process.env, ...env }, encoding: "utf8", timeout: 300_000 });
const [from0, to0] = (process.argv[2] ?? "0-999").split("-").map(Number);
let survived = 0, seen = 0;
MUTANTS.forEach(([name, file, from]) => {
  if (fs.readFileSync(path.join(ROOT, "contracts", file), "utf8").split(from).length !== 2) throw new Error(`"${name}" must match exactly one place in ${file}`);
});
const COURT_TESTS = ["python3", ["-B", "-m", "unittest", "discover", "-s", "tests", "-p", "test_*.py"]];
const EVM_TESTS = ["node", ["--test", "--test-concurrency=1", "tests/evm/tillback.test.mjs"]];
const chosen = MUTANTS.slice(from0, to0 + 1);
// If the tests fail without any break, "caught" would mean nothing.
for (const [tests, needed] of [[COURT_TESTS, chosen.some((m) => m[1] === C)], [EVM_TESTS, chosen.some((m) => m[1] !== C)]]) {
  if (needed && run(...tests, {}).status !== 0) throw new Error("The tests fail without any break. Fix them first.");
}
for (const [name, file, from, to] of chosen) {
  const broken = fs.readFileSync(path.join(ROOT, "contracts", file), "utf8").replace(from, () => to);
  let result;
  if (file === C) {
    fs.writeFileSync(path.join(tmp, C), broken);
    result = run(...COURT_TESTS, { COURT_FILE: path.join(tmp, C) });
  } else {
    // A mutant that does not compile proves nothing, so this throws.
    fs.writeFileSync(path.join(tmp, "own.json"), JSON.stringify(compileUnit(OWN_UNIT, { [`contracts/${file}`]: broken })));
    result = run(...EVM_TESTS, { MUTANT: path.join(tmp, "own.json") });
  }
  seen++;
  if (result.status === 0) survived++;
  console.log(result.status === 0 ? "SURVIVED" : "caught  ", name);
}
console.log(survived ? `${survived} of ${seen} breaks were not caught` : `all ${seen} breaks were caught`);
process.exit(survived ? 1 : 0);
