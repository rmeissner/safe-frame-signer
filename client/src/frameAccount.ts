import {
  type Address,
  type Hex,
  concatHex,
  encodeAbiParameters,
  encodeFunctionData,
  getContractAddress,
  parseAbi,
  zeroHash,
} from "viem";
import { APPROVE_EXECUTION_AND_PAYMENT, FrameMode, type Frame } from "./frameTx.js";

/**
 * Execution gas limit of the `VERIFY` frame of a `FrameAccount` sender. Measured on the devnet (`npm run e2e:account`):
 * the frame is charged what it uses, 361 gas, for a secp256k1 and a leanSPHINCS account. A limit of 360 is rejected by
 * the node ("validation prefix execution failed") and 361 is accepted, so this is the minimum. It has no margin: a
 * change of the account code or of the opcode gas costs changes it.
 */
export const FRAME_ACCOUNT_VERIFY_GAS_LIMIT = 361n;

/**
 * Gas limits of the deploy frame. Estimates: forge needs about 330k execution gas for a `deploy`, and the devnet
 * charges state gas separately (EIP-8037, `docs/devnet.md`), so both limits are generous. Unused gas is not charged.
 * Not measured: the devnet rejects the deploy frame in the first transaction (`docs/devnet.md`), so the estimates stay.
 */
export const DEPLOY_FRAME_ACCOUNT_GAS_LIMIT = 500_000n;
export const DEPLOY_FRAME_ACCOUNT_STATE_GAS_LIMIT = 1_000_000n;

export const frameAccountFactoryAbi = parseAbi([
  "function deploy(address verifier, bytes32 key) returns (address account)",
  "function predict(address verifier, bytes32 key) view returns (address)",
]);

/**
 * Address of the `FrameAccount` for `(verifier, key)` that `factory` deploys: `CREATE2` with salt 0 over
 * `creationCode ‖ abi.encode(verifier, key)`, as `FrameAccountFactory.predict`. `creationCode` is
 * `FrameAccountCode.CREATION_CODE` (`src/generated/FrameAccountCode.sol`).
 */
export function frameAccountAddress(factory: Address, creationCode: Hex, verifier: Address, key: Hex): Address {
  const args = encodeAbiParameters([{ type: "address" }, { type: "bytes32" }], [verifier, key]);
  return getContractAddress({
    opcode: "CREATE2",
    from: factory,
    salt: zeroHash,
    bytecode: concatHex([creationCode, args]),
  });
}

/** Calldata of `FrameAccountFactory.deploy(verifier, key)`. */
export const deployFrameAccountData = (verifier: Address, key: Hex): Hex =>
  encodeFunctionData({ abi: frameAccountFactoryAbi, functionName: "deploy", args: [verifier, key] });

/** `VERIFY` frame whose target is the sender (a `FrameAccount`). `scope` is the `APPROVE` scope in {1, 2, 3}. */
export function frameAccountVerifyFrame(scope: number = APPROVE_EXECUTION_AND_PAYMENT): Frame {
  if (![1, 2, 3].includes(scope)) throw new Error("invalid approve scope");
  return {
    mode: FrameMode.VERIFY,
    flags: scope,
    target: null,
    gasLimit: FRAME_ACCOUNT_VERIFY_GAS_LIMIT,
    stateGasLimit: 0n,
    value: 0n,
    data: "0x",
  };
}

/** `DEFAULT` frame that calls `factory.deploy(verifier, key)`. */
export const deployFrameAccountFrame = (
  factory: Address,
  verifier: Address,
  key: Hex,
  gasLimit: bigint = DEPLOY_FRAME_ACCOUNT_GAS_LIMIT,
  stateGasLimit: bigint = DEPLOY_FRAME_ACCOUNT_STATE_GAS_LIMIT,
): Frame => ({
  mode: FrameMode.DEFAULT,
  flags: 0,
  target: factory,
  gasLimit,
  stateGasLimit,
  value: 0n,
  data: deployFrameAccountData(verifier, key),
});
