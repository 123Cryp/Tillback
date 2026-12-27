"""Runs the real court code for the EVM end-to-end tests. The seat's raw answer comes in, the message goes out."""
import json
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from court_env import court_module, gl, reader, reset  # noqa: E402

job = json.load(sys.stdin)
reset()
gl.world.pages = job.get("pages", {})
gl.world.llm = reader({k: tuple(v) for k, v in job["model"].items()})
RESULTS = {"eth_chainId": hex(5042002), "eth_blockNumber": hex(1000)}


def node(url, call):
    if call["method"] == "eth_call":
        assert call["params"][0]["data"] == job["calldata"], "the court asks for another function or payment"
        return 200, {"result": job["brief"]}
    return 200, {"result": RESULTS[call["method"]]}


gl.world.rpc = node
court = court_module.TillbackCourt(job["outbox"], job["seat"], "https://rpc.testnet.arc.io")
try:
    ruling = json.loads(court.decide(int(job["payment_id"])))
    sent = gl.world.sent[0][2] if gl.world.sent else None
    out = {"ruling": ruling, "sent": sent and [sent[0], sent[1].as_hex, "0x" + sent[2].hex(), sent[3].as_hex]}
except gl.vm.UserError as e:
    out = {"error": str(e)}
print(json.dumps(out))
