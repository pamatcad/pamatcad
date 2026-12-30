#include <Eigen/QR>

// Columns are contiguous in the numerical Jacobian. Complete orthogonal
// decomposition gives a minimum-norm update even for floating mechanisms.
extern "C" int pamat_assembly_step(int rows, int columns, const double* jacobian,
    const double* residual, double* update) {
    try {
        Eigen::Map<const Eigen::MatrixXd> j(jacobian, rows, columns);
        Eigen::Map<const Eigen::VectorXd> r(residual, rows);
        Eigen::Map<Eigen::VectorXd> x(update, columns);
        if (!j.allFinite() || !r.allFinite()) return -1;
        Eigen::CompleteOrthogonalDecomposition<Eigen::MatrixXd> qr;
        qr.setThreshold(1e-8);
        qr.compute(j);
        x = qr.solve(-r);
        return x.allFinite() ? int(qr.rank()) : -1;
    } catch (...) {
        return -1;
    }
}
