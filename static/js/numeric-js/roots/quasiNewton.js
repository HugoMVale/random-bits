import { Vector } from '../linalg/Vector.js';
import { Matrix } from '../linalg/Matrix.js';
import { jacobianForward, scaleVector } from '../numdiff.js';
import { lineSearch } from './lineSearch.js';
import { dogleg } from './dogleg.js';
import { relativeStepLength } from './common.js';
import { validateMaxIter, validateTolerance } from './validation.js';
const EPS = Number.EPSILON;
const SQRT_EPS = Math.sqrt(EPS);
/**
 * Finds the root of a system of nonlinear equations using a quasi-Newton
 * method with optional global strategies.
 *
 * This solver follows Dennis and Schnabel (1996). The user can choose the
 * approach to calculate and update the Jacobian approximation, as well as
 * the global strategy used to improve convergence from remote starting
 * points.
 *
 * The default settings balance convergence reliability and computational
 * efficiency. If the initial guess is close to the root and speed is a
 * priority, consider disabling the global strategy. For more challenging
 * problems, consider disabling Broyden's Jacobian update.
 *
 * > [!Note]
 * > Solving systems of nonlinear equations is a surprisingly complex task —
 * > often more difficult than solving systems of differential equations or
 * > even multivariate optimization problems. Convergence is guaranteed only
 * > when the initial guess is sufficiently close to the root, which is rarely
 * > true in practice. The choice of a good initial guess, appropriate scaling
 * > factors, and a suitable global strategy is an essential part of solving
 * > the problem.
 *
 * Results are validated against `scipy.optimize.root` with `method="hybr"`.
 * See the [comparison table](https://github.com/HugoMVale/numerics-js/blob/main/benchmarks/roots/quasiNewton.scipy.benchmark.md).
 *
 * **References**
 *
 * - J.E. Dennis Jr., R.B. Schnabel, "Numerical Methods for Unconstrained
 *   Optimization and Nonlinear Equations", SIAM, 1996.
 *
 * Non-finite values (`NaN` or `±Infinity`) are handled as follows: if `f(x0)`
 * or a Jacobian is not finite, the solver returns a failure result
 * (`success: false`). If `f` is not finite at a trial point, the global
 * strategies reject the step and backtrack, whereas with `globalMethod: null`
 * the solver returns a failure result.
 *
 * @param f Function whose root is to be found. It must map `n` unknowns to `n` equations.
 * @param x0 Initial guess for the root: a `Vector`, a plain `number[]` or a `Float64Array`.
 * If no user-defined `sclx` is provided, the scaling factors are determined from this value.
 * @param options Configuration options for the solver; see {@link QuasiNewtonOptions}.
 * @returns A `VectorRootResult` with the root solution and diagnostics.
 * @throws {TypeError} If `x0`, `options.sclx` or `options.sclf` is not a `VectorLike`.
 * @throws {RangeError} If `x0` has no components, if `sclx` or `sclf` does not have as many
 * components as `x0` (`f` maps `n` unknowns to `n` equations), if `maxIter` is not a finite
 * strictly positive integer, if `tolx`, `tolf`, `maxLenFactor`, `trustLen` or `epsf` is outside its
 * documented range, if `f(x0)` has a different dimension than `x0`, if `J0` is not an `n`×`n`
 * matrix, or if `jac` returns a matrix that is not `n`×`n` (at any iteration).
 * @throws {Error} If `sclx` or `sclf` contains a value that is not strictly
 * positive, or if `globalMethod` is not `'line-search'`, `'dogleg'`, or
 * `null`.
 *
 * @example
 * ```ts
 * import { Vector } from 'numerics-js/linalg';
 * import { quasiNewton } from 'numerics-js/roots';
 *
 * // Steady-state concentrations of A, B, C at the outlet of a CSTR with a
 * // consecutive reaction scheme A+B->C, C+B->D.
 * const A0 = 1.0, B0 = 2.0, C0 = 0.0, k1 = 1e-3, k2 = 5e-4, tau = 1e3;
 * const f = (x: Vector) => {
 *     const A = x.get(0);
 *     const B = x.get(1);
 *     const C = x.get(2);
 *     return Vector.from([
 *         (A0 - A) / tau - k1 * A * B,
 *         (B0 - B) / tau - k1 * A * B,
 *         (C0 - C) / tau + k1 * A * B - k2 * C * B,
 *     ]);
 * };
 * const result = quasiNewton(f, [0.5, 1.0, 0.5]);
 * console.log(result);
 * ```
 *
 * Output:
 * ```text
 * {
 *   method: 'Quasi-Newton (Global: Dogleg, Broyden update)',
 *   success: true,
 *   message: 'Scaled residual ||sclf*f(x)||∞ is at most `tolf`.',
 *   evaluations: 11,
 *   evaluationsJacobian: 0,
 *   iterations: 5,
 *   x: Vector {
 *     data: Float64Array(3) [
 *       0.41421352884099183,
 *       1.41421352884099,
 *       0.34314585087266003
 *     ]
 *   },
 *   fx: Vector {
 *     data: Float64Array(3) [
 *       9.484310992818878e-11,
 *       9.484311166291226e-11,
 *       -2.2689164606913385e-10
 *     ]
 *   },
 *   Jx: Matrix {
 *     _rows: 3,
 *     _cols: 3,
 *     data: Float64Array(9) [
 *       -0.002258737205195089,
 *       -0.0006576136302667394,
 *       -0.0000327507748313307,
 *       -0.001258737204565406,
 *       -0.0016576136324643798,
 *       -0.00003275077541458123,
 *       0.0013170456146685168,
 *       0.0005501917069028699,
 *       -0.001628743353253245
 *     ]
 *   }
 * }
 * ```
 */
export function quasiNewton(f, x0, options = {}) {
    // Owned copy: it becomes the first iterate, which may be returned, so it must never alias
    // the caller's data.
    const x0v = Vector.asVector(x0, true);
    const n = x0v.size;
    if (n === 0) {
        throw new RangeError('quasiNewton: x0 must have at least one component.');
    }
    // Option ranges. Non-finite or non-positive values would otherwise make the solver loop
    // forever (e.g. `tolx <= 0` or `NaN` radii in dogleg) or fail with obscure errors.
    if (options.maxIter !== undefined)
        validateMaxIter('quasiNewton', options.maxIter);
    validateTolerance('quasiNewton', 'tolx', options.tolx, true);
    validateTolerance('quasiNewton', 'tolf', options.tolf);
    validateTolerance('quasiNewton', 'epsf', options.epsf);
    if (options.maxLenFactor !== undefined && !(options.maxLenFactor > 0)) {
        throw new RangeError(`quasiNewton: maxLenFactor must be strictly positive, got ${options.maxLenFactor}.`);
    }
    if (options.trustLen !== undefined && Number.isNaN(options.trustLen)) {
        throw new RangeError('quasiNewton: trustLen must not be NaN.');
    }
    // Scaling factors are only read, so they are not copied.
    const sclxUser = options.sclx === undefined ? undefined : Vector.asVector(options.sclx);
    const sclfUser = options.sclf === undefined ? undefined : Vector.asVector(options.sclf);
    for (const [name, v] of [
        ['sclx', sclxUser],
        ['sclf', sclfUser]
    ]) {
        if (v === undefined)
            continue;
        if (v.size !== n) {
            throw new RangeError(`quasiNewton: ${name} must have ${n} components, got ${v.size}.`);
        }
        if (!v.data.every((value) => value > 0)) {
            throw new Error(`quasiNewton: ${name} must contain strictly positive values.`);
        }
    }
    const sclx = sclxUser ?? scaleVector(x0v);
    const tolx = options.tolx ?? 1e-10;
    const tolf = options.tolf ?? 1e-5;
    const maxIter = options.maxIter ?? 100;
    const maxLenFactor = options.maxLenFactor ?? 1e3;
    const broydenUpdate = options.broydenUpdate ?? true;
    const jacCheck = options.jacCheck ?? true;
    const globalMethod = options.globalMethod === undefined ? 'dogleg' : options.globalMethod;
    if (globalMethod !== null && globalMethod !== 'line-search' && globalMethod !== 'dogleg') {
        throw new Error(`quasiNewton: unknown globalMethod '${String(globalMethod)}'.`);
    }
    let method = 'Quasi-Newton';
    const methodOptions = [`Global: ${titleCase(globalMethod ?? 'none')}`];
    if (broydenUpdate)
        methodOptions.push('Broyden update');
    method += ' (' + methodOptions.join(', ') + ')';
    let nFev = 0;
    let nJev = 0;
    // All evaluations of `f` (including those made by finite differences and by the
    // global strategies) go through this wrapper, which counts them.
    const countedF = (x) => {
        nFev += 1;
        return f(x);
    };
    const failure = (message, iterations, x, fx, Jx) => ({
        method,
        success: false,
        message,
        evaluations: nFev,
        evaluationsJacobian: nJev,
        iterations,
        x,
        fx,
        Jx
    });
    // Evaluates the Jacobian at `x` (with `fx = f(x)`), either with the user-supplied
    // `jac` or by forward finite differences, and counts the evaluations. `at` names the point in
    // error messages.
    const evaluateJacobian = (x, fx, at) => {
        let J;
        if (options.jac) {
            J = options.jac(x);
            nJev += 1;
            if (J.rows !== n || J.cols !== n) {
                throw new RangeError(`quasiNewton: jac(${at}) must have dimensions ${n}x${n}, got ${J.rows}x${J.cols}.`);
            }
        }
        else {
            J = jacobianForward(countedF, x, { fx, sclx, epsf: options.epsf });
        }
        return { J, finite: J.allFinite() };
    };
    let xc = x0v;
    let fc = countedF(xc);
    if (fc.size !== n) {
        throw new RangeError(`quasiNewton: f(x0) must have dimension ${n}, got ${fc.size}.`);
    }
    if (!fc.allFinite()) {
        return failure('f(x0) contains non-finite values.', 0, xc, fc, null);
    }
    // Jacobian at x0.
    const nonFiniteJacobianX0 = (J) => failure('Jacobian at x0 contains non-finite values.', 0, xc, fc, J);
    // Initial Jacobian approximation provided by the user (never checked).
    const J0 = options.J0?.copy();
    if (J0) {
        if (J0.rows !== n || J0.cols !== n) {
            throw new RangeError(`quasiNewton: J0 must have dimensions ${n}x${n}, got ${J0.rows}x${J0.cols}.`);
        }
        if (!J0.allFinite()) {
            return nonFiniteJacobianX0(J0);
        }
    }
    // User-supplied Jacobian at x0: needed as the starting Jacobian (if `J0` is not
    // provided) or to check it against a finite-difference approximation.
    let Jjac;
    if (options.jac && (!J0 || jacCheck)) {
        const { J, finite } = evaluateJacobian(xc, fc, 'x0');
        if (!finite) {
            return nonFiniteJacobianX0(J);
        }
        Jjac = J;
    }
    // Check `jac(x0)` against a finite-difference approximation.
    if (jacCheck && Jjac) {
        const Jfd = jacobianForward(countedF, xc, { fx: fc, sclx: sclx, epsf: options.epsf });
        const epsfEff = options.epsf !== undefined ? Math.max(options.epsf, EPS) : EPS;
        const tol = 1e2 * Math.sqrt(epsfEff);
        if (!Jjac.allClose(Jfd, { atol: tol, rtol: tol })) {
            return failure('User-provided Jacobian `jac` does not match finite-difference approximation.', 0, xc, fc, Jjac);
        }
    }
    // Starting Jacobian: `J0`, else `jac(x0)`, else a finite-difference approximation.
    let Jc;
    if (J0) {
        Jc = J0;
    }
    else if (Jjac) {
        Jc = Jjac;
    }
    else {
        const { J, finite } = evaluateJacobian(xc, fc, 'x0');
        if (!finite) {
            return nonFiniteJacobianX0(J);
        }
        Jc = J;
    }
    // Set f scaling factors (default: inverse of the per-equation max |J_ij|).
    const sclf = sclfUser ??
        Jc.abs()
            .max(1)
            .map((v) => 1 / (v === 0 ? 1 : v));
    // Check initial solution with a tight tolerance.
    if (sclf.mult(fc).normInf() <= 1e-2 * tolf) {
        return {
            method,
            success: true,
            message: 'Scaled residual ||sclf*f(x0)||∞ of the initial guess is at most 1e-2*`tolf`.',
            evaluations: nFev,
            evaluationsJacobian: nJev,
            iterations: 0,
            x: xc,
            fx: fc,
            Jx: Jc
        };
    }
    // Set maximum step length for global methods.
    const maxLen = maxLenFactor * Math.max(sclx.mult(x0v).norm(), sclx.norm());
    // Objective function for global methods: 1/2*||sclf*f(x)||².
    const fN = (x) => {
        const fx = countedF(x);
        const fNx = 0.5 * sclf.mult(fx).normSq();
        return [fNx, fx];
    };
    let consecutiveMaxSteps = 0;
    let trustLen = options.trustLen === undefined ? 0 : Math.min(options.trustLen, maxLen);
    let restart = true;
    let nIter;
    let Q;
    let R;
    let gc = new Vector(0);
    let fNc;
    let message = '';
    let success = false;
    let xp;
    let fp;
    let terminated = false;
    for (nIter = 1; nIter <= maxIter; nIter++) {
        // QR decomposition of the scaled Jacobian.
        if (!broydenUpdate || restart) {
            const scaledJ = Jc.copy();
            for (let i = 0; i < sclf.size; i++)
                scaledJ.scaleRowSelf(i, sclf.get(i));
            ({ Q, R } = scaledJ.qr());
        }
        // Condition number of R (column-scaled by sclx).
        const Rcond = divideColumnsBy(R, sclx).cond1Upper();
        // Solve (Q*R)*p = -sclf*fc.
        let p;
        let Rstep = R;
        const sclf_fc = sclf.mult(fc);
        if (Rcond < 1 / SQRT_EPS) {
            const rhs = Q.transpose().mulVec(sclf_fc);
            p = R.solveUpper(rhs).mult(-1);
            if (globalMethod) {
                gc = R.transpose().mulVec(rhs);
            }
        }
        else {
            const H = R.transpose().matmul(R);
            const Hnorm = H.div(sclx.outer(sclx)).norm1(); // could be made more efficient, but probably not worth it.
            for (let i = 0; i < n; i++) {
                H.set(i, i, H.get(i, i) + Math.sqrt(n * EPS) * Hnorm * sclx.get(i) ** 2);
            }
            gc = R.transpose().mulVec(Q.transpose().mulVec(sclf_fc));
            const L = H.cholesky();
            p = L.solveCholesky(gc).mult(-1);
            Rstep = L.transpose();
        }
        // Current value of the global-method objective, 1/2*||sclf*f(xc)||².
        fNc = 0.5 * sclf_fc.normSq();
        // Compute the actual x step.
        const ctx = {
            fN,
            p,
            xc,
            fc: fNc,
            gc,
            R: Rstep,
            tolx,
            sclx,
            maxLen,
            trustLen
        };
        let step;
        if (globalMethod === null) {
            // No global strategy: take the full quasi-Newton step as-is.
            const xpFull = ctx.xc.add(ctx.p);
            const [fpFull, FpFull] = ctx.fN(xpFull);
            step = {
                success: true,
                wasMaxStep: true,
                xp: xpFull,
                fp: fpFull,
                Fp: FpFull,
                trustLen
            };
        }
        else if (globalMethod === 'line-search') {
            step = lineSearch(ctx);
        }
        else {
            step = dogleg(ctx);
        }
        consecutiveMaxSteps = step.wasMaxStep ? consecutiveMaxSteps + 1 : 0;
        trustLen = step.trustLen;
        // A step is rejected if the strategy failed or if it returned a non-finite
        // objective value. In both cases the current iterate and its function value
        // are kept (strategies do not guarantee meaningful values on failure).
        const nonFiniteStep = step.success && !Number.isFinite(step.fp);
        if (!step.success || nonFiniteStep) {
            xp = xc;
            fp = fc;
        }
        else {
            xp = step.xp;
            fp = step.Fp;
        }
        // If the global-method step failed, restart once with a fresh Jacobian.
        if (broydenUpdate && !step.success && !restart) {
            const { J, finite } = evaluateJacobian(xc, fc, 'x');
            Jc = J;
            if (!finite) {
                return failure('Jacobian at the current iterate contains non-finite values.', nIter, xc, fc, Jc);
            }
            restart = true;
            continue;
        }
        // User callback, called before the built-in checks so that it takes precedence.
        const cb = options.callback?.(nIter, xp, fp);
        // Check termination and convergence conditions.
        let stop;
        if (cb?.stop) {
            message = 'Terminated by user callback.';
            success = cb.success;
            stop = true;
        }
        else if (nonFiniteStep) {
            message =
                'f returned non-finite values at the proposed step. Consider using a global method (`globalMethod`).';
            stop = true;
        }
        else if (!step.success) {
            message =
                'Last global step failed to decrease ||sclf*f(x)||₂ sufficiently. Either `x` is ' +
                    'close to a root and no more accuracy is possible, or the secant approximation to ' +
                    'the Jacobian is inaccurate, or `tolx` is too large.';
            stop = true;
        }
        else if (sclf.mult(fp).normInf() <= tolf) {
            message = 'Scaled residual ||sclf*f(x)||∞ is at most `tolf`.';
            success = true;
            stop = true;
        }
        else if (relativeStepLength(xp.sub(xc), xp, sclx) <= tolx) {
            message =
                'Scaled step size ||Δx/max(x, 1/sclx)||∞ is at most `tolx`. `x` may be an approximate root, but it is also ' +
                    'possible that the algorithm is making slow progress and is not near a root, or ' +
                    'that `tolx` is too large.';
            success = true;
            stop = true;
        }
        else if (globalMethod && consecutiveMaxSteps >= 5) {
            message =
                'Maximum number (5) of consecutive steps of length `maxLen` reached. Perhaps stuck ' +
                    'in a flat region or `maxLen` is too small.';
            stop = true;
        }
        else {
            stop = false;
        }
        if (stop) {
            xc = xp;
            fc = fp;
            terminated = true;
            break;
        }
        // Update Jacobian.
        if (broydenUpdate) {
            ({ Q, R } = updateBroyden(xc, xp, fc, fp, Q, R, sclx, sclf));
        }
        else {
            const { J, finite } = evaluateJacobian(xp, fp, 'x');
            Jc = J;
            if (!finite) {
                return failure('Jacobian at the current iterate contains non-finite values.', nIter, xp, fp, Jc);
            }
        }
        // Next iteration.
        xc = xp;
        fc = fp;
        restart = false;
    }
    if (!terminated) {
        message = `Maximum number of iterations (${maxIter}) reached.`;
    }
    if (broydenUpdate) {
        Jc = Q.matmul(R);
        for (let i = 0; i < n; i++)
            Jc.setRow(i, Jc.row(i).mult(1 / sclf.get(i)));
    }
    return {
        method,
        success,
        message,
        evaluations: nFev,
        evaluationsJacobian: nJev,
        iterations: Math.min(nIter, maxIter),
        x: xc,
        fx: fc,
        Jx: Jc
    };
}
/**
 * Performs a Broyden rank-1 update of the QR decomposition of a Jacobian
 * approximation, using scaling factors for both `x` and `f` to improve
 * numerical conditioning. Mutates `Qc`/`Rc` in place (via `Matrix.qrUpdateSelf`)
 * and returns them.
 *
 * **References**
 *
 * - J.E. Dennis Jr., R.B. Schnabel, "Numerical Methods for Unconstrained
 *   Optimization and Nonlinear Equations", SIAM, 1996.
 *
 * @param xc Current value of the variable vector.
 * @param xp Next value of the variable vector.
 * @param fc Current function value, `f(xc)`.
 * @param fp Next function value, `f(xp)`.
 * @param Qc Orthogonal factor of the current Jacobian QR decomposition. Mutated in place.
 * @param Rc Upper-triangular factor of the current Jacobian QR decomposition. Mutated in place.
 * @param sclx Scaling factors for the components of `x`.
 * @param sclf Scaling factors for the components of `f`.
 * @returns The updated `{ Q, R }` factorization (the same, mutated, objects).
 */
function updateBroyden(xc, xp, fc, fp, Qc, Rc, sclx, sclf) {
    const s = xp.sub(xc);
    const y = fp.sub(fc);
    const w0 = sclf.mult(y).sub(Qc.mulVec(Rc.mulVec(s)));
    const threshold = sclf.mult(fp.abs().add(fc.abs())).mult(EPS);
    const w = w0.map((wi, i) => (Math.abs(wi) < threshold.get(i) ? 0 : wi));
    const t = s.mult(sclx.mult(sclx));
    const v = t.mult(1 / s.dot(t));
    return Matrix.qrUpdateSelf({ Q: Qc, R: Rc }, w, v);
}
// -----------------------------------------------------------------
// Small helpers.
// -----------------------------------------------------------------
/** Returns a copy of `M` with column `j` divided by `v.get(j)`, for every column. */
function divideColumnsBy(M, v) {
    const res = M.copy();
    for (let j = 0; j < res.cols; j++) {
        for (let i = 0; i < res.rows; i++) {
            res.set(i, j, res.get(i, j) / v.get(j));
        }
    }
    return res;
}
/** Title-cases a hyphen/space-separated label, e.g. `'line-search' -> 'Line-Search'`. */
function titleCase(s) {
    return s.replace(/(^|[\s-])([a-z])/g, (_m, sep, ch) => sep + ch.toUpperCase());
}
