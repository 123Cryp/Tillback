"""Loads the court on the offline SDK stand-in. Shared by the unit tests and by the EVM end-to-end test."""
import importlib.util
import os
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tests" / "stub"))
import genlayer as gl  # noqa: E402
from genlayer.types import Address  # noqa: E402

COURT_FILE = pathlib.Path(os.environ.get("COURT_FILE", ROOT / "contracts" / "tillback_court.py"))
spec = importlib.util.spec_from_file_location("tillback_court", COURT_FILE)
court_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(court_module)

OUTBOX, SEAT, RPC = "0x" + "0b" * 20, "0x" + "5e" * 20, "https://rpc.testnet.arc.io"


def reset():
    w = gl.world
    w.pages, w.validator_pages, w.validator_llm, w.tamper = {}, None, None, None
    w.rpc = w.validator_rpc = None
    w.sent, w.values, w.fetched, w.prompts, w.posts = [], [], [], [], []
    w.role, w.inside, w.status_name = "leader", False, "status"
    w.llm = lambda prompt: {"verdict": "UNCLEAR", "policy_quote": "", "evidence_quote": ""}
    gl.message.sender_address = Address("0x" + "11" * 20)
    gl.message.value = 0


def block_of(prompt, name):
    found = re.search(r"<<<" + name + r"[^\n]*\n(.*?)\n" + name.split(" ")[0] + r">>>", prompt, re.S)
    return found.group(1) if found else ""


def reader(rules):
    """A model stand-in: the first rule whose key stands in the prompt's data decides."""
    def run(prompt):
        if "<<<EVIDENCE\n" in prompt:
            quote = prompt.split("<<<EVIDENCE\n", 1)[1].split("\nEVIDENCE>>>", 1)[0]
            return {"supports": any(quote == r[2] for r in rules.values())}
        for key, (verdict, policy_quote, evidence_quote) in rules.items():
            if key in prompt:
                return {"verdict": verdict, "policy_quote": policy_quote, "evidence_quote": evidence_quote}
        return {"verdict": "UNCLEAR", "policy_quote": "", "evidence_quote": ""}
    return run


def encode_brief(numbers, texts):
    def word(v):
        return int(v).to_bytes(32, "big")

    nums = word(len(numbers)) + b"".join(word(v) for v in numbers)
    bodies = [t if isinstance(t, bytes) else t.encode() for t in texts]
    heads, tails = [], b""
    for body in bodies:
        heads.append(word(32 * len(bodies) + len(tails)))
        tails += word(len(body)) + body + b"\0" * (-len(body) % 32)
    strings = word(len(bodies)) + b"".join(heads) + tails
    return "0x" + (word(64) + word(64 + len(nums)) + nums + strings).hex()
