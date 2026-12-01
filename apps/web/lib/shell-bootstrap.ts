export interface ShellBootstrapOptions<Identity, Balance> {
  loadIdentity: () => Promise<Identity>;
  loadBalance: () => Promise<Balance>;
  hasCredentials: () => boolean;
  onIdentity: (identity: Identity) => void;
  onBalance: (balance: Balance) => void;
  onIdentityError: (error: unknown) => void;
  onBalanceError: (error: unknown) => void;
  onSignedOut: () => void;
}

/** Starts independent shell reads and fences late completions after unmount or sign-out. */
export function startShellBootstrap<Identity, Balance>(options: ShellBootstrapOptions<Identity, Balance>) {
  let active = true;
  let signedOut = false;

  const fail = (kind: 'identity' | 'balance', error: unknown) => {
    if (!active || signedOut) return;
    if (!options.hasCredentials()) {
      signedOut = true;
      options.onSignedOut();
      return;
    }
    if (kind === 'identity') options.onIdentityError(error);
    else options.onBalanceError(error);
  };

  void options.loadIdentity().then(
    (identity) => { if (active && !signedOut) options.onIdentity(identity); },
    (error) => fail('identity', error),
  );
  void options.loadBalance().then(
    (balance) => { if (active && !signedOut) options.onBalance(balance); },
    (error) => fail('balance', error),
  );

  return () => { active = false; };
}
