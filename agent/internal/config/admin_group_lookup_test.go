package config

import (
	"errors"
	"fmt"
	"syscall"
	"testing"
)

const (
	testAzureAdminSID = "S-1-12-1-101721115-1262647598-2277725622-3080613453"
	testAzureUserSID  = "S-1-12-1-1-2-3-4"
	testDomainUserSID = "S-1-5-21-9-9-9-1001"
)

func azureADLocalGroupLookupErr() error {
	return fmt.Errorf(`list local groups of AzureAD\JustinLeroux: %w`, syscall.Errno(winErrorNoSuchDomain))
}

// TestAdminGroupMemberAzureADOwnerWhenDomainCannotBeContacted: an Azure AD
// folder owner must be decided from local Administrators SIDs when listing
// local groups of AzureAD\user fails with error 1355. An admin SID is trusted.
// A non-admin Azure AD SID is not. A domain account stays unverified.
func TestAdminGroupMemberAzureADOwnerWhenDomainCannotBeContacted(t *testing.T) {
	lookupErr := azureADLocalGroupLookupErr()
	if !localGroupNameLookupUnavailable(lookupErr) {
		t.Fatal("error 1355 was not treated as a domain that could not be contacted")
	}

	member, err := decideAdminGroupMember(testAzureAdminSID, true, nil, false, lookupErr)
	if err != nil || !member {
		t.Fatalf("Azure AD administrator: member=%v err=%v, want a member", member, err)
	}

	member, err = decideAdminGroupMember(testAzureUserSID, false, nil, false, lookupErr)
	if err != nil || member {
		t.Fatalf("Azure AD standard user: member=%v err=%v, want not a member", member, err)
	}

	_, err = decideAdminGroupMember(testDomainUserSID, false, nil, false, lookupErr)
	if err == nil {
		t.Fatal("a domain account whose name lookup failed was decided without the domain")
	}
	if !errors.Is(err, lookupErr) && err.Error() != lookupErr.Error() {
		t.Fatalf("domain account err = %v, want the name-lookup failure", err)
	}

	sidWalkErr := errors.New("enumerate local Administrators")
	_, err = decideAdminGroupMember(testAzureAdminSID, false, sidWalkErr, false, lookupErr)
	if err == nil {
		t.Fatal("an Azure AD owner was decided although the local SID walk failed")
	}
}

// TestConfigOwnerVerdictAzureADFolderOwner: the machine-config trust check
// accepts a folder the elevated Azure AD administrator owns, and still refuses
// a folder owned by an Azure AD account that is not an administrator.
func TestConfigOwnerVerdictAzureADFolderOwner(t *testing.T) {
	lookupErr := azureADLocalGroupLookupErr()
	stubAdminLookup(t, func(sid string) (bool, error) {
		switch sid {
		case testAzureAdminSID:
			return decideAdminGroupMember(sid, true, nil, false, lookupErr)
		case testAzureUserSID:
			return decideAdminGroupMember(sid, false, nil, false, lookupErr)
		default:
			return false, lookupErr
		}
	})

	if got := configOwnerVerdictFor(testAzureAdminSID); got != configOwnerTrusted {
		t.Errorf("Azure AD administrator verdict = %v, want trusted", got)
	}
	if got := configOwnerVerdictFor(testAzureUserSID); got != configOwnerUntrusted {
		t.Errorf("Azure AD standard user verdict = %v, want untrusted", got)
	}

	adminOwned := hardenedDirSecurity()
	adminOwned.OwnerSID = testAzureAdminSID
	adminOwned.ACEs = append(append([]programDataACE(nil), adminOwned.ACEs...), programDataACE{
		Type: aceTypeAccessAllowed, Mask: testFullControl, SID: testAzureAdminSID,
	})
	if err := checkConfigObjectTrust(`C:\ProgramData\Breeze`, adminOwned); err != nil {
		t.Errorf("folder owned by the Azure AD administrator was refused: %v", err)
	}

	userOwned := hardenedDirSecurity()
	userOwned.OwnerSID = testAzureUserSID
	err := checkConfigObjectTrust(`C:\ProgramData\Breeze`, userOwned)
	if !errors.Is(err, ErrConfigDirUntrusted) || errors.Is(err, errConfigOwnerUnverified) {
		t.Errorf("folder owned by an Azure AD standard user: err = %v, want untrusted", err)
	}

	evidence, _, err := replaceEvidence(adminOwned, nil)
	if err != nil || evidence != "" {
		t.Errorf("Azure AD administrator folder: evidence=%q err=%v, want the folder kept", evidence, err)
	}
	evidence, _, err = replaceEvidence(userOwned, nil)
	if err != nil || evidence == "" {
		t.Errorf("Azure AD standard-user folder: evidence=%q err=%v, want replacement", evidence, err)
	}
}
