// Mode is chosen by the local UI. A model action cannot change it.
const confirmAccounts = new Set<string>()
const owner = (scope: string) => scope.split('/')[0]
export const automatic = (scope: string) => !confirmAccounts.has(owner(scope))
export function setAutomatic(scope: string, value: boolean) {
  if (value) confirmAccounts.delete(owner(scope))
  else confirmAccounts.add(owner(scope))
}
export function clearModes() {
  confirmAccounts.clear()
}
