// One range per worktree. PORT is the conventional default for a web server.
export function sessionPorts(setup) {
 if (!setup?.portStart) return {};
 const low = String(setup.portStart), high = String(setup.portEnd);
 return { PORT: low, OMP_PORT_START: low, OMP_PORT_END: high };
}
