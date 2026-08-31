export type Operator = {
  id: string;
  email: string;
  name: string;
};

export type ProjectControls = ContractProjectControls;
export type Project = OperatorProject;
export type Approval = ContractApproval;
import type {
  Approval as ContractApproval,
  OperatorProject,
  ProjectControls as ContractProjectControls,
} from "@lantern/contracts";
