package repository

import (
	"testing"

	"river-api/internal/apperrors"
	"river-api/internal/models"

	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func newCollectionRepo(t *testing.T) (CollectionRepository, *gorm.DB) {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.AutoMigrate(&models.Collection{}, &models.CollectionItem{}))
	return NewCollectionRepository(db), db
}

func newTestCollection(t *testing.T, repo CollectionRepository) *models.Collection {
	t.Helper()
	col := &models.Collection{UserID: uuid.NewString(), Name: "Favourites"}
	require.NoError(t, repo.Create(col))
	return col
}

// Regression for #260: removing an item used to soft-delete it, leaving a row
// in idx_col_item_unique that made re-adding the same media fail.
func TestCollectionRepository_RemoveThenReAdd(t *testing.T) {
	repo, db := newCollectionRepo(t)
	col := newTestCollection(t, repo)
	mediaID := uuid.NewString()

	item := &models.CollectionItem{CollectionID: col.ID.String(), MediaType: "movie", MediaID: mediaID}
	require.NoError(t, repo.AddItem(item))
	require.NoError(t, repo.RemoveItem(item.ID.String()))

	var count int64
	require.NoError(t, db.Unscoped().Model(&models.CollectionItem{}).Where("id = ?", item.ID).Count(&count).Error)
	assert.Zero(t, count, "removed item should be hard-deleted")

	again := &models.CollectionItem{CollectionID: col.ID.String(), MediaType: "movie", MediaID: mediaID}
	require.NoError(t, repo.AddItem(again))

	found, err := repo.FindItemByMedia(col.ID.String(), "movie", mediaID)
	require.NoError(t, err)
	assert.Equal(t, again.ID, found.ID)
}

func TestCollectionRepository_AddDuplicateIsConflict(t *testing.T) {
	repo, _ := newCollectionRepo(t)
	col := newTestCollection(t, repo)
	mediaID := uuid.NewString()

	require.NoError(t, repo.AddItem(&models.CollectionItem{CollectionID: col.ID.String(), MediaType: "movie", MediaID: mediaID}))
	err := repo.AddItem(&models.CollectionItem{CollectionID: col.ID.String(), MediaType: "movie", MediaID: mediaID})
	assert.ErrorIs(t, err, apperrors.ErrConflict)
}

func TestCollectionRepository_DeleteHardDeletesItems(t *testing.T) {
	repo, db := newCollectionRepo(t)
	col := newTestCollection(t, repo)
	require.NoError(t, repo.AddItem(&models.CollectionItem{CollectionID: col.ID.String(), MediaType: "movie", MediaID: uuid.NewString()}))
	require.NoError(t, repo.AddItem(&models.CollectionItem{CollectionID: col.ID.String(), MediaType: "tvshow", MediaID: uuid.NewString()}))

	require.NoError(t, repo.Delete(col.ID.String()))

	var count int64
	require.NoError(t, db.Unscoped().Model(&models.CollectionItem{}).Where("collection_id = ?", col.ID.String()).Count(&count).Error)
	assert.Zero(t, count)
	_, err := repo.FindByID(col.ID.String())
	assert.ErrorIs(t, err, apperrors.ErrNotFound)
}
