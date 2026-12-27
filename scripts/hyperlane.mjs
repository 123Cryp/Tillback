// The Hyperlane formats that Tillback relies on: message, id, signed checkpoint and multisig metadata.
// Nothing here can create a ruling. The ISM on Arc only accepts a checkpoint signed by the announced validator.
import { concatHex, decodeAbiParameters, encodeAbiParameters, encodePacked, hexToBigInt, keccak256, padHex, recoverMessageAddress, size, slice, toHex } from "viem";

export const GENLAYER_DOMAIN = 4221;
export const ARC_DOMAIN = 5042002;
export const DISPATCH_ABI = [
  { type: "event", name: "Dispatch", inputs: [{ name: "sender", type: "address", indexed: true }, { name: "destination", type: "uint32", indexed: true }, { name: "recipient", type: "bytes32", indexed: true }, { name: "message", type: "bytes" }] },
  { type: "event", name: "InsertedIntoTree", inputs: [{ name: "messageId", type: "bytes32" }, { name: "index", type: "uint32" }] },
];

export function encodeMessage({ nonce = 0, origin, sender, destination, recipient, body }) {
  return encodePacked(
    ["uint8", "uint32", "uint32", "bytes32", "uint32", "bytes32", "bytes"],
    [3, nonce, origin, padHex(sender), destination, padHex(recipient), body],
  );
}

export function decodeMessage(m) {
  return {
    id: keccak256(m),
    nonce: Number(hexToBigInt(slice(m, 1, 5))),
    origin: Number(hexToBigInt(slice(m, 5, 9))),
    sender: slice(m, 21, 41),
    destination: Number(hexToBigInt(slice(m, 41, 45))),
    recipient: slice(m, 57, 77),
    body: size(m) > 77 ? slice(m, 77) : "0x",
  };
}

const ENVELOPE = [{ type: "uint8" }, { type: "address" }, { type: "uint64" }, { type: "uint32" }, { type: "bytes" }];
const RULING = [{ type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }];

export const encodeEnvelope = ({ source, sequence = 1n, chain = GENLAYER_DOMAIN, payload, version = 1 }) =>
  encodeAbiParameters(ENVELOPE, [version, source, sequence, chain, payload]);
export const encodeRuling = (id, round, verdict, facts) => encodeAbiParameters(RULING, [BigInt(id), BigInt(round), BigInt(verdict), BigInt(facts)]);

export function decodeRuling(body) {
  const [version, source, sequence, chain, payload] = decodeAbiParameters(ENVELOPE, body);
  const [id, round, verdict, facts] = decodeAbiParameters(RULING, payload);
  return { version, source, sequence, chain, id, round: Number(round), verdict: Number(verdict), facts: toHex(facts, { size: 32 }) };
}

export function checkpointHash({ origin, tree, root, index, messageId }) {
  const domain = keccak256(encodePacked(["uint32", "bytes32", "string"], [origin, padHex(tree), "HYPERLANE"]));
  return keccak256(encodePacked(["bytes32", "bytes32", "uint32", "bytes32"], [domain, root, index, messageId]));
}

export const metadata = ({ tree, root, index, signatures }) =>
  concatHex([padHex(tree), root, toHex(index, { size: 4 }), ...signatures]);

/** Reads a checkpoint file of the validator and proves that the pinned validator signed this message. */
export async function readCheckpoint(json, { origin, tree, messageId, validator }) {
  const v = json.value ?? json;
  const c = v.checkpoint ?? v;
  const file = { root: c.root, index: Number(c.index), id: v.message_id ?? c.message_id };
  if (String(file.id).toLowerCase() !== messageId.toLowerCase()) throw new Error("The checkpoint is for another message");
  const s = json.serialized_signature ?? concatHex([padHex(json.signature.r), padHex(json.signature.s), toHex(json.signature.v)]);
  const signer = await recoverMessageAddress({
    message: { raw: checkpointHash({ origin, tree, root: file.root, index: file.index, messageId }) }, signature: s,
  });
  if (signer.toLowerCase() !== validator.toLowerCase()) throw new Error(`Signed by ${signer} and not by ${validator}`);
  return metadata({ tree, root: file.root, index: file.index, signatures: [s] });
}

/** s3://bucket/region/folder as announced on chain, as a public https address. */
export function checkpointUrl(location, index) {
  const m = /^s3:\/\/([^/]+)\/([^/]+)(?:\/(.+))?$/.exec(location);
  if (!m) throw new Error(`Unknown storage location ${location}`);
  const folder = m[3] ? `${m[3].replace(/\/$/, "")}/` : "";
  return `https://${m[1]}.s3.${m[2]}.amazonaws.com/${folder}checkpoint_${index}_with_id.json`;
}
