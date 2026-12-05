package main

import (
	"bytes"
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"image"
	"net/http"
)

//go:embed product_catalog.json
var productCatalogJSON []byte

type catalogPhoto struct {
	Key      string `json:"key"`
	Name     string `json:"name"`
	Keywords string `json:"keywords"`
}

var productCatalog = func() map[string]catalogPhoto {
	var entries []catalogPhoto
	if err := json.Unmarshal(productCatalogJSON, &entries); err != nil {
		panic(err)
	}
	catalog := make(map[string]catalogPhoto, len(entries))
	for _, entry := range entries {
		catalog[entry.Key] = entry
	}
	return catalog
}()

type productPhotoInput struct {
	Key   string `json:"key"`
	Data  []byte `json:"data"`
	media string
}

func parseProductPhoto(raw json.RawMessage) (productPhotoInput, error) {
	var photo productPhotoInput
	if bytes.Equal(raw, []byte("null")) {
		return photo, nil
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&photo); err != nil || len(photo.Data) == 0 && photo.Key == "" {
		return photo, errors.New("Выберите изображение из каталога или загрузите фото")
	}
	if photo.Key != "" {
		if _, ok := productCatalog[photo.Key]; !ok || photo.Data != nil {
			return photo, errors.New("Выберите изображение из каталога")
		}
	} else if photo.Data != nil {
		if len(photo.Data) > 4<<20 {
			return photo, errors.New("Размер фото должен быть до 4 МБ")
		}
		config, format, err := image.DecodeConfig(bytes.NewReader(photo.Data))
		if err != nil || config.Width <= 0 || config.Height <= 0 ||
			int64(config.Width)*int64(config.Height) > 24_000_000 || (format != "jpeg" && format != "png") {
			return photo, errors.New("Выберите фото JPEG или PNG размером до 4 МБ и 24 Мп")
		}
		if _, _, err := image.Decode(bytes.NewReader(photo.Data)); err != nil {
			return photo, errors.New("Не удалось открыть фото")
		}
		photo.media = "image/" + format
	}
	return photo, nil
}

func saveProductPhoto(ctx context.Context, tx *sql.Tx, id int64, photo productPhotoInput) error {
	if photo.media == "" {
		_, err := tx.ExecContext(ctx, "DELETE FROM product_photos WHERE product_id=$1", id)
		return err
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO product_photos(product_id,media_type,content) VALUES($1,$2,$3)
		ON CONFLICT(product_id) DO UPDATE SET revision=excluded.revision,media_type=excluded.media_type,content=excluded.content
		WHERE (product_photos.media_type,product_photos.content) IS DISTINCT FROM (excluded.media_type,excluded.content)`,
		id, photo.media, photo.Data)
	return err
}

func (s *server) productPhoto(w http.ResponseWriter, r *http.Request, _ user) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var media string
	var data []byte
	if err := s.db.QueryRowContext(r.Context(), "SELECT media_type,content FROM product_photos WHERE product_id=$1", id).Scan(&media, &data); err != nil {
		stockError(w, err)
		return
	}
	w.Header().Set("Content-Type", media)
	w.Header().Set("Cache-Control", "private, no-store")
	_, _ = w.Write(data)
}
