package main

import (
	"strings"
	"testing"

	"golang.org/x/crypto/bcrypt"
)

func TestPasswordCharacterLengthAndCompatibility(t *testing.T) {
	if validPassword(strings.Repeat("я", 5)) || !validPassword(strings.Repeat("я", 6)) ||
		!validPassword(strings.Repeat("🌷", 72)) || validPassword(strings.Repeat("🌷", 73)) {
		t.Fatal("password limits must count Unicode characters")
	}
	password := strings.Repeat("🌷", 72)
	hash, err := hashPassword(password)
	if err != nil {
		t.Fatal(err)
	}
	if !passwordMatches(hash, password) || passwordMatches(hash, strings.Repeat("🌷", 71)+"🌹") {
		t.Fatal("new hashes must compare the whole Unicode password")
	}
	legacy := strings.Repeat("я", 6)
	oldHash, err := bcrypt.GenerateFromPassword([]byte(legacy), bcrypt.MinCost)
	if err != nil {
		t.Fatal(err)
	}
	if !passwordMatches(string(oldHash), legacy) {
		t.Fatal("existing bcrypt passwords must still work")
	}
}
