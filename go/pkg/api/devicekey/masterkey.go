package devicekey

import (
	"cmp"
	"context"
	"errors"
	"regexp"
	"slices"

	"connectrpc.com/connect"

	apiv1 "github.com/lobehub/lobehub/go/gen/lobehub/api/v1"
	"github.com/lobehub/lobehub/go/pkg/api/identity"
)

// masterKeyName is 16 bytes in base64url, which the devices derive from the key.
var masterKeyName = regexp.MustCompile(`^[\w-]{22}$`)

func (s *Service) GetMasterKey(ctx context.Context, _ *apiv1.GetMasterKeyRequest) (*apiv1.GetMasterKeyResponse, error) {
	id, shares, err := s.store.masterKey(ctx, identity.Of(ctx).UserID)
	if err != nil {
		return nil, err
	}
	out := &apiv1.GetMasterKeyResponse{}
	for publicKey, it := range shares {
		out.Shares = append(out.Shares, &apiv1.MasterKeyShare{
			MasterKeyId: id, PublicKey: publicKey, Sealed: it.Sealed, SealedBy: it.SealedBy, Signature: it.Signature,
		})
	}
	slices.SortFunc(out.Shares, func(a, b *apiv1.MasterKeyShare) int { return cmp.Compare(a.PublicKey, b.PublicKey) })
	return out, nil
}

func (s *Service) CreateMasterKey(ctx context.Context, r *apiv1.CreateMasterKeyRequest) (*apiv1.CreateMasterKeyResponse, error) {
	user := identity.Of(ctx).UserID
	it, err := s.checkShare(ctx, user, r.Share)
	if err != nil {
		return nil, err
	}
	if r.Share.SealedBy != r.Share.PublicKey {
		return nil, invalid("the first share is for the device that made the master key")
	}
	created, err := s.store.createMasterKey(ctx, user, r.Share.MasterKeyId, r.Share.PublicKey, it)
	if err != nil {
		return nil, err
	}
	if !created {
		return nil, connect.NewError(connect.CodeAlreadyExists, errors.New("the account has a master key"))
	}
	return &apiv1.CreateMasterKeyResponse{}, nil
}

func (s *Service) ShareMasterKey(ctx context.Context, r *apiv1.ShareMasterKeyRequest) (*apiv1.ShareMasterKeyResponse, error) {
	user := identity.Of(ctx).UserID
	it, err := s.checkShare(ctx, user, r.Share)
	if err != nil {
		return nil, err
	}
	given, err := s.store.shareMasterKey(ctx, user, r.Share.MasterKeyId, r.Share.PublicKey, it)
	if err != nil {
		return nil, err
	}
	if !given {
		return nil, connect.NewError(connect.CodeFailedPrecondition, errors.New("the account has another master key, or none"))
	}
	return &apiv1.ShareMasterKeyResponse{}, nil
}

func (s *Service) RemoveMasterKey(ctx context.Context, r *apiv1.RemoveMasterKeyRequest) (*apiv1.RemoveMasterKeyResponse, error) {
	if r.MasterKeyId == "" {
		return nil, invalid("master_key_id is missing")
	}
	if err := s.store.removeMasterKey(ctx, identity.Of(ctx).UserID, r.MasterKeyId); err != nil {
		return nil, err
	}
	return &apiv1.RemoveMasterKeyResponse{}, nil
}

// checkShare checks all that can be checked without the master key: that it has the
// form of a share, and that a device of the user made it for a device of the user.
// The devices check more when they open it, and do not rely on this.
func (s *Service) checkShare(ctx context.Context, user string, r *apiv1.MasterKeyShare) (share, error) {
	if !masterKeyName.MatchString(r.GetMasterKeyId()) {
		return share{}, invalid("master_key_id is not the id of a master key")
	}
	sealed, err := encoding.DecodeString(r.Sealed)
	if err != nil || len(sealed) != sealedSize {
		return share{}, invalid("sealed is not an encrypted master key")
	}
	maker, err := parsePublicKey(r.SealedBy)
	if err != nil {
		return share{}, invalid("sealed_by is not a device key")
	}
	payload := frame([]byte(user), []byte(r.MasterKeyId), []byte(r.PublicKey), sealed)
	if !signed(maker, sharing, payload, r.Signature) {
		return share{}, invalid("the signature is not of sealed_by for this share")
	}
	keys, err := s.store.keys(ctx, user)
	if err != nil {
		return share{}, err
	}
	for _, key := range []string{r.PublicKey, r.SealedBy} {
		if _, registered := keys[key]; !registered {
			return share{}, connect.NewError(connect.CodeFailedPrecondition, errors.New("the device is not registered"))
		}
	}
	return share{Sealed: r.Sealed, SealedBy: r.SealedBy, Signature: r.Signature}, nil
}
