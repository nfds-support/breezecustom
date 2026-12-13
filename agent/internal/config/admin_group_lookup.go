package config

import (
	"errors"
	"strings"
	"syscall"
)

// Windows account-lookup codes. Spelled out so the Azure AD fallback can be
// tested on every platform, not only when the Windows syscalls run.
const (
	winErrorNoLogonServers         syscall.Errno = 1311 // ERROR_NO_LOGON_SERVERS
	winErrorNoSuchDomain           syscall.Errno = 1355 // ERROR_NO_SUCH_DOMAIN
	winErrorTimeout                syscall.Errno = 1460 // ERROR_TIMEOUT
	winRPCServerUnavailable        syscall.Errno = 1722 // RPC_S_SERVER_UNAVAILABLE
	winRPCCallFailed               syscall.Errno = 1726 // RPC_S_CALL_FAILED
	winRPCCallFailedDNE            syscall.Errno = 1727 // RPC_S_CALL_FAILED_DNE
	winErrorTrustedDomainFailure   syscall.Errno = 1788 // ERROR_TRUSTED_DOMAIN_FAILURE
	winErrorTrustedRelationFailure syscall.Errno = 1789 // ERROR_TRUSTED_RELATIONSHIP_FAILURE
	winErrorNetlogonNotStarted     syscall.Errno = 1792 // ERROR_NETLOGON_NOT_STARTED
	winErrorDCNotFound             syscall.Errno = 1908 // ERROR_DOMAIN_CONTROLLER_NOT_FOUND
)

// entraAccountSID reports an Azure AD / Entra ID account SID (S-1-12-1-...).
// Those accounts resolve on the machine to AzureAD\user, but NetUserGetLocalGroups
// then treats AzureAD as a domain and fails with ERROR_NO_SUCH_DOMAIN when that
// pseudo-domain cannot be contacted. Local Administrators membership for the
// same SID is stored on the machine and does not need that name lookup.
func entraAccountSID(sid string) bool {
	return strings.HasPrefix(sid, "S-1-12-1-")
}

// localGroupNameLookupUnavailable reports a local-group lookup that failed
// because the account's domain could not be contacted. The live Azure AD
// failure is error 1355 with "The specified domain either does not exist or
// could not be contacted."
func localGroupNameLookupUnavailable(err error) bool {
	if err == nil {
		return false
	}
	var errno syscall.Errno
	if errors.As(err, &errno) {
		switch errno {
		case winErrorNoLogonServers, winErrorNoSuchDomain, winErrorTimeout,
			winRPCServerUnavailable, winRPCCallFailed, winRPCCallFailedDNE,
			winErrorTrustedDomainFailure, winErrorTrustedRelationFailure,
			winErrorNetlogonNotStarted, winErrorDCNotFound:
			return true
		}
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "specified domain either does not exist or could not be contacted")
}

// decideAdminGroupMember combines a SID walk of the local Administrators group
// with the older name-based local-group lookup.
//
// A SID match is enough: the owner is an administrator. When the name lookup
// fails because AzureAD cannot be contacted, an Entra owner is decided from
// the SID walk alone. A completed walk that did not find the SID means the
// owner is not an administrator. A domain account (S-1-5-21) whose name lookup
// fails stays undecided, because nested domain groups are not visible in the
// local SID walk.
func decideAdminGroupMember(ownerSID string, sidMember bool, sidErr error, nameMember bool, nameErr error) (bool, error) {
	if sidErr == nil && sidMember {
		return true, nil
	}
	if nameErr == nil {
		return nameMember, nil
	}
	if sidErr == nil && entraAccountSID(ownerSID) && localGroupNameLookupUnavailable(nameErr) {
		return false, nil
	}
	return false, nameErr
}
