"use client";

import { createContext, useContext } from "react";

/** The workspace whose domain this is, for the signup page's closed state; null on plain Atrium. */
export interface SignupBrand {
  orgName: string | null;
  primaryColor: string | null;
}

const SignupBrandContext: React.Context<SignupBrand> = createContext<SignupBrand>({ orgName: null, primaryColor: null });

export function SignupBrandProvider({
  value,
  children,
}: {
  value: SignupBrand;
  children: React.ReactNode;
}): React.ReactElement {
  return <SignupBrandContext.Provider value={value}>{children}</SignupBrandContext.Provider>;
}

export function useSignupBrand(): SignupBrand {
  return useContext(SignupBrandContext);
}
