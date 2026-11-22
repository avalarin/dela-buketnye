package main

import (
	"crypto/sha256"
	"encoding/base64"
	"strings"
	"unicode/utf8"

	"golang.org/x/crypto/bcrypt"
)

const minPasswordChars = 6
const maxPasswordChars = 72
const passwordHashPrefix = "bcrypt-sha256:"

var dummyHash, _ = hashPassword("unused-invalid-account-password")

func validPassword(password string) bool {
	count := utf8.RuneCountInString(password)
	return utf8.ValidString(password) && count >= minPasswordChars && count <= maxPasswordChars
}

// Prehash to a fixed ASCII representation so bcrypt can accept any valid Unicode password.
func bcryptInput(password string) []byte {
	digest := sha256.Sum256([]byte(password))
	return []byte(base64.RawStdEncoding.EncodeToString(digest[:]))
}

func hashPassword(password string) (string, error) {
	hash, err := bcrypt.GenerateFromPassword(bcryptInput(password), bcrypt.DefaultCost)
	if err != nil {
		return "", err
	}
	return passwordHashPrefix + string(hash), nil
}

func passwordMatches(hash, password string) bool {
	if encoded, ok := strings.CutPrefix(hash, passwordHashPrefix); ok {
		return bcrypt.CompareHashAndPassword([]byte(encoded), bcryptInput(password)) == nil
	}
	return len(password) <= 72 && bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)) == nil
}
