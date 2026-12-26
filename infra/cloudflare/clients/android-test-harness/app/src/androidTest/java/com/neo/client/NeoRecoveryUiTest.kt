package com.neo.client

import androidx.test.core.app.ActivityScenario
import androidx.test.espresso.Espresso.onView
import androidx.test.espresso.action.ViewActions.click
import androidx.test.espresso.matcher.ViewMatchers.isDisplayed
import androidx.test.espresso.matcher.ViewMatchers.withText
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.Assert.assertTrue

@RunWith(AndroidJUnit4::class)
class NeoRecoveryUiTest {
    @Test
    fun savedRecoveryKeyConfirmationRequiresReentry() {
        ActivityScenario.launch(NeoTestActivity::class.java).use {
            onView(withText("8. Prepare local recovery key (offline)")).perform(click())
            onView(withText("Save your recovery key")).check { view, _ ->
                assertTrue(view.isDisplayed)
            }

            onView(withText("I saved it")).perform(click())
            onView(withText("Confirm saved recovery key")).check { view, _ ->
                assertTrue(view.isDisplayed)
            }

            // A blank re-entry must fail. The old implementation incorrectly
            // confirmed by checking the key already held in memory.
            onView(withText("Confirm saved key")).perform(click())
            onView(withText("FAIL — the re-entered key did not authenticate this local test envelope."))
                .check { view, _ -> assertTrue(view.isDisplayed) }
        }
    }
}
