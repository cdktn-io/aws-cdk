import type { IResolveContext } from '../resolvable';
import { Intrinsic } from './intrinsic';
import { backendOf } from './synthesis-backend';

/**
 * An `Aws.*` pseudo parameter, rendered by the synthesis backend of the stack that resolves it.
 *
 * Its value is `{ Ref: name }`, which is what the CloudFormation backend answers.
 */
export class PseudoIntrinsic extends Intrinsic {
  private readonly pseudoName: string;

  constructor(name: string) {
    super({ Ref: name });
    this.pseudoName = name;
  }

  public resolve(context: IResolveContext): any {
    return backendOf(context.scope).resolvePseudo(this.pseudoName, context);
  }
}
