import type {
  Approval as ContractApproval,
  ApplicationControls as ContractApplicationControls,
  OperatorApplication,
} from "@lantern/contracts";

export type Operator = {
  id: string;
  email: string;
  name: string;
};

export type ApplicationControls = ContractApplicationControls;
export type Application = OperatorApplication;
export type Approval = ContractApproval;
